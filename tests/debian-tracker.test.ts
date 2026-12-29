import { expect, it } from "vitest";
import { request, reply } from "./fixtures/public-feed.js";
import {
  collectDebianTracker,
  debianInventory,
} from "../deploy/ci/debian-tracker.mjs";

const os = 'ID=debian\nVERSION_CODENAME="trixie"';
const pkg =
  "Package: libexample1\nStatus: install ok installed\nVersion: 2:1.0~rc-1+b2";
const pair = { sourcePackage: "example", release: "trixie" };
const id = "CVE-2025-1234";
const fixed = { status: "resolved", fixed_version: "2:1.0-1+deb13u1" };
const feed = {
  example: {
    [id]: {
      description: "discard",
      releases: { trixie: fixed, bookworm: { status: "open" } },
    },
  },
  unrelated: {},
};

it("maps installed binaries to the source version and codename, ignoring continuation text", () => {
  const status = [
    pkg + "\nSource: example (2:1.0~rc-1)\nDescription: test\n Source: ignore",
    "Package: libother\nStatus: hold ok installed\nVersion: 1.0\nSource: example",
    "Package: standalone\nStatus: install ok installed\nVersion: 1.1",
    "Package: old\nStatus: deinstall ok config-files",
  ].join("\n\n");
  expect(debianInventory(os, status)).toEqual({
    status: "ok",
    installed: [
      {
        ...pair,
        binary: "libexample1",
        binaryVersion: "2:1.0~rc-1+b2",
        sourceVersion: "2:1.0~rc-1",
      },
      {
        ...pair,
        binary: "libother",
        binaryVersion: "1.0",
        sourceVersion: "1.0",
      },
      {
        release: "trixie",
        binary: "standalone",
        binaryVersion: "1.1",
        sourcePackage: "standalone",
        sourceVersion: "1.1",
      },
    ],
  });
  expect(debianInventory("ID=debian", pkg).status).toBe("missing");
  expect(debianInventory(os, pkg + "\nSource: example (bad)").status).toBe(
    "invalid",
  );
});

it("selects distinct requested pairs and keeps tracker evidence without descriptions", async () => {
  reply(200, feed);
  const result = await collectDebianTracker([pair, pair]);
  expect(result).toMatchObject({
    status: "ok",
    lastModified: null,
    revalidated: false,
  });
  if (result.status !== "ok") throw new Error();
  expect(result.groups).toEqual([
    { ...pair, coverage: "ok", count: 1, issues: [{ id, ...fixed }] },
  ]);
  expect(request.mock.calls[0]?.[0]).toMatchObject({
    servername: "security-tracker.debian.org",
    path: "/tracker/data/json",
  });
  expect(request).toHaveBeenCalledTimes(1);
});

it("distinguishes missing package and release, unknown status and literal zero", async () => {
  reply(200, {
    example: {
      [id]: {
        releases: {
          trixie: { status: "undetermined" },
          bookworm: { status: "resolved", fixed_version: "0" },
        },
      },
    },
  });
  expect(
    await collectDebianTracker([
      pair,
      { ...pair, release: "bookworm" },
      { ...pair, release: "sid" },
      { ...pair, sourcePackage: "other" },
    ]),
  ).toMatchObject({
    status: "partial",
    groups: [
      { release: "bookworm", coverage: "ok", issues: [{ fixed_version: "0" }] },
      { release: "sid", coverage: "missing", issues: [{ status: null }] },
      {
        release: "trixie",
        coverage: "unknown",
        issues: [{ status: "undetermined" }],
      },
      { sourcePackage: "other", coverage: "missing", issues: [] },
    ],
  });
});

it("only revalidates an identical selection, preserving fetch and source times", async () => {
  const modified = "Wed, 01 Jan 2025 00:00:00 GMT";
  reply(200, feed, { "last-modified": modified });
  const previous = await collectDebianTracker([pair]);
  reply(304, null);
  const next = await collectDebianTracker([pair], previous);
  expect(next).toEqual({
    ...previous,
    checkedAt: next.checkedAt,
    revalidated: true,
    lastModified: modified,
  });
  expect(request.mock.calls[1]?.[0].headers).toHaveProperty(
    "If-Modified-Since",
    modified,
  );
  reply(304, null);
  expect(
    await collectDebianTracker([{ ...pair, release: "bookworm" }], previous),
  ).toMatchObject({ status: "missing", reason: "unusable-cache" });
  expect(request.mock.calls[2]?.[0].headers).not.toHaveProperty(
    "If-Modified-Since",
  );
  reply(503, null);
  expect(await collectDebianTracker([pair], previous)).toMatchObject({
    status: "missing",
    reason: "http",
  });
});

it("rejects malformed evidence and excessive declared size", async () => {
  for (const data of [
    {},
    { example: null },
    {
      example: {
        [id]: { releases: { trixie: { ...fixed, fixed_version: 123 } } },
      },
    },
  ]) {
    reply(200, data);
    expect((await collectDebianTracker([pair])).status).toBe("invalid");
  }
  reply(200, feed, { "content-length": String(128 * 1024 ** 2 + 1) });
  expect((await collectDebianTracker([pair])).status).toBe("invalid");
});
