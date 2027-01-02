import type { LookupAddress } from "node:dns";
import { EventEmitter } from "node:events";
import type { RequestOptions } from "node:https";
import { Readable } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { collectCisaKev } from "../deploy/ci/cisa-kev.mjs";
import { collectPublicJson } from "../deploy/ci/public-feed.mjs";

const lookup = vi.hoisted(() =>
  vi.fn<
    (host: string, options: { all: boolean }) => Promise<LookupAddress[]>
  >(),
);
const request = vi.hoisted(() =>
  vi.fn<
    (options: RequestOptions, respond: (body: Readable) => void) => EventEmitter
  >(),
);
vi.mock("node:dns/promises", () => ({ lookup }));
vi.mock("node:https", () => ({ request }));

const checkedAt = "2025-01-02T00:00:00.000Z";
const dateReleased = "2024-03-01T12:34:56.1234Z";
const entry = {
  cveID: "CVE-2024-1234",
  dateAdded: "2024-02-29",
  dueDate: "2024-03-21",
};
const catalog = { dateReleased, count: 1, vulnerabilities: [entry] };
const etag = 'W/"revision"';

function respond(
  statusCode: number,
  body: string | Buffer[] = "",
  headers: Record<string, string> = {},
  complete = true,
) {
  const response = Object.assign(
    Readable.from(typeof body === "string" ? [Buffer.from(body)] : body),
    {
      statusCode,
      headers: { "content-type": "text/plain; charset=utf-8", ...headers },
      complete,
    },
  );
  request.mockImplementationOnce((_, callback) =>
    Object.assign(new EventEmitter(), {
      end: () => callback(response),
    }),
  );
  return response;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(checkedAt));
  lookup
    .mockReset()
    .mockResolvedValue([{ address: "185.199.108.133", family: 4 }]);
  request.mockReset();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("pins the approved file, retains TLS identity and reduces duplicates independent of order", async () => {
  const other = { ...entry, cveID: "CVE-2023-12345" };
  const rows = [
    { ...entry, dateAdded: "2024-03-01" },
    { ...entry, dueDate: "2024-03-22" },
    { ...entry, notes: "discard" },
    other,
  ];
  for (const vulnerabilities of [rows, rows.toReversed()]) {
    respond(
      200,
      JSON.stringify({
        dateReleased,
        count: rows.length,
        vulnerabilities,
        title: "discard",
      }),
      { etag },
    );
    expect(await collectCisaKev()).toEqual({
      source: "cisa-kev",
      checkedAt,
      dateReleased,
      status: "ok",
      etag,
      revalidated: false,
      count: 2,
      vulnerabilities: [other, entry],
    });
  }
  expect(lookup).toHaveBeenCalledWith("raw.githubusercontent.com", {
    all: true,
  });
  expect(request.mock.calls[0]?.[0].checkServerIdentity).toBeTypeOf("function");
  expect(request.mock.calls[0]?.[0]).toMatchObject({
    hostname: "185.199.108.133",
    port: 443,
    method: "GET",
    path: "/cisagov/kev-data/main/known_exploited_vulnerabilities.json",
    servername: "raw.githubusercontent.com",
    rejectUnauthorized: true,
    agent: false,
    headers: {
      Host: "raw.githubusercontent.com",
      "Accept-Encoding": "identity",
    },
  });
});

it.each([
  null,
  {},
  { ...catalog, count: 2 },
  { ...catalog, count: 0, vulnerabilities: [] },
  { ...catalog, dateReleased: "2024-02-30T00:00:00Z" },
  { ...catalog, dateReleased: "2025-01-03T00:00:00Z" },
  { ...catalog, dateReleased: "2024-03-01" },
  ...[
    null,
    { cveID: "CVE-2024-123" },
    { cveID: "CVE-2024-1234\nextra" },
    { dateAdded: "2023-02-29" },
    { dateAdded: "2024-03-02" },
    { dueDate: "2024-02-28" },
    { dueDate: "2024-04-31" },
  ].map((change) => ({
    ...catalog,
    count: 2,
    vulnerabilities: [entry, change && { ...entry, ...change }],
  })),
])("rejects an invalid catalog as a whole, case %#", async (value) => {
  respond(200, JSON.stringify(value));
  expect(await collectCisaKev()).toEqual({
    source: "cisa-kev",
    checkedAt,
    status: "invalid",
  });
});

it("rejects truncated, malformed, incorrectly encoded and oversized bodies", async () => {
  const body = JSON.stringify(catalog);
  const large = Buffer.alloc(8 * 1024 * 1024, 32);
  for (const response of [
    respond(200, body.slice(0, -1)),
    respond(200, body, {}, false),
    respond(200, body, { "content-length": String(body.length + 1) }),
    respond(200, body, { "content-length": String(large.length + 1) }),
    respond(200, [large, Buffer.from(body)]),
    respond(200, body, { "content-encoding": "gzip" }),
    respond(200, body, { "content-type": "text/html" }),
    respond(200, [
      Buffer.from('{"ignored":"'),
      Buffer.from([255]),
      Buffer.from('",' + body.slice(1)),
    ]),
  ]) {
    expect(await collectCisaKev()).toMatchObject({ status: "invalid" });
    expect(response.destroyed).toBe(true);
  }
});

it("only revalidates a complete prior catalog and preserves its release time", async () => {
  respond(200, JSON.stringify(catalog), { etag });
  const previous = await collectCisaKev();
  vi.setSystemTime(new Date("2025-01-03T00:00:00Z"));
  respond(304);
  expect(await collectCisaKev(previous)).toEqual({
    ...previous,
    checkedAt: "2025-01-03T00:00:00.000Z",
    revalidated: true,
  });
  expect(request.mock.calls[1]?.[0].headers).toMatchObject({
    "If-None-Match": etag,
  });
  for (const bad of [
    undefined,
    { ...previous, count: 2 },
    { ...previous, source: "other" },
    { ...previous, etag: "*" },
  ]) {
    respond(304);
    expect(await collectCisaKev(bad)).toMatchObject({
      status: "missing",
      reason: "unusable-cache",
    });
    expect(request.mock.calls.at(-1)?.[0].headers).not.toHaveProperty(
      "If-None-Match",
    );
  }
  respond(304, "", { etag: '"other"' });
  expect(await collectCisaKev(previous)).toMatchObject({ status: "missing" });
  respond(500);
  expect(await collectCisaKev(previous)).toEqual({
    source: "cisa-kev",
    checkedAt: "2025-01-03T00:00:00.000Z",
    status: "missing",
    reason: "http",
  });
});

it.each([
  [429, "60", 60000],
  [403, "Thu, 02 Jan 2025 00:02:00 GMT", 120000],
  [429, "bad", null],
] as const)("defers HTTP %i without retrying", async (code, hint, delay) => {
  respond(code, "", { "retry-after": hint });
  expect(await collectCisaKev()).toMatchObject({
    status: "missing",
    reason: "rate-limit",
    retryAfterMs: delay,
  });
  expect(request).toHaveBeenCalledTimes(1);
});

it("never follows a redirect, even on the same host", async () => {
  for (const location of [
    "/other",
    "https://127.0.0.1/",
    "http://example.org/",
  ]) {
    respond(302, "", { location });
    expect(await collectCisaKev()).toMatchObject({
      status: "missing",
      reason: "http",
    });
  }
  expect(request).toHaveBeenCalledTimes(3);
});

it("rejects URL input before DNS and refuses private destinations", async () => {
  for (const source of [
    "https://raw.githubusercontent.com/other",
    "http://localhost",
    "__proto__",
  ])
    expect(await collectPublicJson(source, null)).toEqual({
      status: "invalid",
    });
  expect(lookup).not.toHaveBeenCalled();
  lookup.mockResolvedValue([
    { address: "::1", family: 6 },
    { address: "169.254.169.254", family: 4 },
  ]);
  expect(await collectCisaKev()).toMatchObject({
    status: "missing",
    reason: "destination",
  });
  expect(request).not.toHaveBeenCalled();
});

it("bounds DNS and reports transport failures without exposing error text", async () => {
  const controller = new AbortController();
  const timeout = vi
    .spyOn(AbortSignal, "timeout")
    .mockReturnValueOnce(controller.signal);
  lookup.mockImplementationOnce(() => new Promise(() => {}));
  const pending = collectCisaKev();
  controller.abort();
  expect(await pending).toMatchObject({ status: "missing", reason: "timeout" });
  expect(timeout).toHaveBeenCalledWith(15000);
  expect(request).not.toHaveBeenCalled();
  request.mockImplementationOnce(() => {
    const req = new EventEmitter();
    return Object.assign(req, {
      end: () => req.emit("error", new Error("private details")),
    });
  });
  expect(await collectCisaKev()).toEqual({
    source: "cisa-kev",
    checkedAt,
    status: "missing",
    reason: "network",
  });
});
