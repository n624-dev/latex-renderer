import { googleFontFamily } from "../packages/renderer-core/src/google-fonts.js";
import { fixture as googleFixture } from "./fixtures/google-fonts.js";
import {
  RendererDatabase,
  FontUpdates,
  bindInspectedFontsource,
} from "@latex-renderer/database";
import { authority, sourceFixture } from "./helpers/fontsource.js";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  confirmFontsourceContinuity,
  previewFontsourceConfirmation,
} from "../packages/renderer-core/src/fontsource-continuity.js";
import { EventEmitter } from "node:events";
import type { RequestOptions } from "node:https";
import { Readable } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  FontSource,
  ReviewedFontRecord,
} from "../packages/contracts/src/font-supply.js";
import { localFontCatalogue } from "../packages/renderer-core/src/font-catalogue.js";
import { blob } from "./helpers/font-evidence.js";
import { defined } from "./helpers/assert-defined.js";

const publicIp = "104.18.32.47";
let ip = publicIp;
let peer = publicIp;
const requests: RequestOptions[] = [];
type Reply = {
  status?: number;
  body?: string;
  headers?: Record<string, string>;
  complete?: boolean;
};
const replies: Reply[] = [];
const lookup = vi.fn(() => Promise.resolve([{ address: ip, family: 4 }]));
const sleep = vi.fn(() => Promise.resolve());
vi.mock("node:dns/promises", () => ({ lookup: () => lookup() }));
vi.mock("@latex-renderer/shared/retry", async (original) => ({
  ...(await original<typeof import("@latex-renderer/shared/retry")>()),
  sleep: () => sleep(),
}));
vi.mock("node:https", async (original) => ({
  ...(await original<typeof import("node:https")>()),
  request(options: RequestOptions, receive: (response: Readable) => void) {
    const req = Object.assign(new EventEmitter(), {
      destroy(error: Error) {
        req.emit("error", error);
        req.emit("close");
      },
      end() {
        requests.push(options);
        const {
          status = 200,
          body = "data",
          headers = {},
          complete = true,
        } = defined(replies.shift());
        const response = Object.assign(Readable.from([Buffer.from(body)]), {
          statusCode: status,
          headers,
          complete,
          headersDistinct: Object.fromEntries(
            Object.entries(headers).map(([k, v]) => [k, [v]]),
          ),
        });
        response.once("close", () => req.emit("close"));
        receive(response);
      },
    });
    queueMicrotask(() =>
      req.emit("socket", { authorized: true, remoteAddress: peer }),
    );
    return req;
  },
}));

let clock = 0;
beforeEach(() => {
  clock += 120_000;
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  ip = peer = publicIp;
  requests.length = replies.length = 0;
  vi.clearAllMocks();
});
afterEach(() => {
  vi.restoreAllMocks();
});

const sources = [
  "google-fonts",
  "debian-main",
  "github-releases",
  "fontsource",
] as const;
const asset = "github-production-release-asset/12/ab-cd";
function record(
  source: FontSource["source"] = "google-fonts",
  itemId = "demo",
): ReviewedFontRecord {
  const archive = source === "debian-main" || source === "github-releases";
  const woff = source === "fontsource";
  const original = blob(archive ? "member" : "data");
  const paths = {
    "google-fonts": "ofl/demo/A.ttf",
    "debian-main": "f/fonts-demo/fonts-demo_1_all.deb",
    "github-releases": "foundry/demo/releases/download/v1/demo.zip",
    fontsource: "@fontsource/demo@1.2.3/files/demo-latin-400-normal.woff2",
  };
  return {
    path: paths[source],
    member: archive ? "fonts/Internal.ttf" : null,
    releaseAssetPath: source === "github-releases" ? asset : null,
    output: woff ? blob("lossless") : original,
    chargedBytes: 4096,
    entry: {
      source: {
        source,
        itemId,
        version:
          source === "google-fonts" ? "a".repeat(40) : woff ? "1.2.3" : "v1",
        artifact: blob("data"),
      },
      filename: woff ? "Demo.woff2" : "Demo.ttf",
      version: "1",
      original,
      faces: [
        {
          index: 0,
          family: "明朝 É",
          style: "Regular",
          postScriptName: "Demo-Regular",
          weight: 400,
        },
      ],
      engines: ["lualatex", "xelatex"],
      license: {
        licenseName: "Example",
        licenseText: blob("Terms"),
        copyright: "Example",
        basis: "review",
        evidence: blob("review"),
        reservedNames: [],
        documents: [],
        rights: {
          server: "allow",
          thirdPartyRender: "unknown",
          privateUse: "allow",
          sharedUse: "deny",
          distributeOriginal: "unknown",
          redistributeInPack: "deny",
          unpack: "allow",
          convert: "unknown",
          modify: "deny",
          embedPdf: "allow",
          subsetPdf: "allow",
          deliverSvg: "unknown",
          backup: "allow",
          restore: "allow",
        },
      },
    },
  };
}
function catalogue(...records: ReviewedFontRecord[]) {
  return localFontCatalogue({
    records,
    complete: true,
    enabledSources: sources,
  });
}
const signal = new AbortController().signal;
function fetchRow(row: ReviewedFontRecord) {
  return catalogue(row)(() => "acquire").acquire(row.entry.source, signal);
}

it("keeps disabled, partial and unresolved reads out of preparation", async () => {
  const row = record();
  for (const snapshot of [
    { complete: true },
    { complete: false, enabledSources: sources },
  ]) {
    const view = localFontCatalogue({ records: [row], ...snapshot })(
      () => "acquire",
    );
    expect(view.matches("Demo.ttf")).toEqual({ entries: [], complete: false });
    expect(view.reviewed(row.entry.source)).toBeUndefined();
    await expect(view.acquire(row.entry.source, signal)).rejects.toThrow();
  }
  expect(catalogue(row)(() => undefined).matches("Demo.ttf").complete).toBe(
    false,
  );
  expect(lookup).not.toHaveBeenCalled();
});

it("returns detached F3 alias matches and reviews only within the current actor view", () => {
  const first = record(),
    second = record("google-fonts", "other");
  const pin = structuredClone(first.entry.source);
  const local = catalogue(first, second);
  const view = local((p) => (p.itemId === "demo" ? "acquire" : "hidden"));
  first.entry.filename = "Changed.ttf";
  for (const name of ["明朝 e\u0301", "DEMO.ttf", "demo-regular"]) {
    const page = view.matches(name);
    expect(page).toEqual({ entries: [record().entry], complete: true });
    defined(page.entries[0]).filename = "Changed.ttf";
  }
  expect(view.reviewed(pin)).toEqual({
    entry: record().entry,
    output: first.output,
    archive: false,
    chargedBytes: 4096,
  });
  expect(view.reviewed(second.entry.source)).toBeUndefined();
  expect(local(() => "read").reviewed(pin)).toBeUndefined();
  expect(local(() => "read").matches("demo.ttf").entries).toHaveLength(2);
  expect(view.matches("Demo")).toEqual({ entries: [], complete: true });
  expect(lookup).not.toHaveBeenCalled();
});

it("does not truncate conflicts or hide an uncertain match", () => {
  const rows = Array.from({ length: 65 }, (_, i) =>
    record("google-fonts", String(i)),
  );
  const local = catalogue(...rows);
  expect(local(() => "read").matches("demo.ttf")).toEqual({
    entries: [],
    complete: false,
  });
  expect(
    local((p) => (p.itemId === "64" ? "hidden" : "read")).matches("demo.ttf")
      .entries,
  ).toHaveLength(64);
  expect(
    local((p) => (p.itemId === "1" ? undefined : "read")).matches("demo.ttf")
      .complete,
  ).toBe(false);
});

it("rejects mismatched, duplicate and unreviewed pins without a network lookup", async () => {
  const row = record();
  const { source } = row.entry;
  const view = catalogue(row)(() => "acquire");
  for (const pin of [
    { ...source, itemId: "other" },
    { ...source, version: "b".repeat(40) },
    { ...source, artifact: blob("fake") },
    { ...source, artifact: { ...source.artifact, size: 5 } },
    { ...source, url: "https://example.org" },
  ]) {
    expect(view.reviewed(pin)).toBeUndefined();
    await expect(view.acquire(pin, signal)).rejects.toThrow();
  }
  expect(catalogue(row, row)(() => "read").matches("demo.ttf").complete).toBe(
    false,
  );
  const changed = record();
  changed.output =
    changed.entry.original =
    changed.entry.source.artifact =
      blob("fake");
  expect(
    catalogue(row, changed)(() => "acquire").reviewed(source),
  ).toBeUndefined();
  defined(row.entry.license).rights.backup = "unknown";
  await expect(fetchRow(row)).rejects.toThrow();
  defined(row.entry.license).basis = "declaration";
  expect(catalogue(row)(() => "read").matches("demo.ttf").complete).toBe(false);
  expect(lookup).not.toHaveBeenCalled();
});

it("binds one exact archive member per pin and rejects path aliases", async () => {
  const row = record("debian-main"),
    other = record("debian-main", "other");
  for (const member of [
    null,
    "../Internal.ttf",
    "fonts\\Internal.ttf",
    "/Internal.ttf",
    "fonts/Internal.ttf",
    "FONTS/internal.ttf",
    "x%2fInternal.ttf",
    "fonts/Other.otf",
  ]) {
    other.member = member;
    expect(
      catalogue(row, other)(() => "read").matches("demo.ttf").complete,
    ).toBe(false);
  }
  other.member = "fonts/Second.ttf";
  const view = catalogue(row, other)(() => "acquire");
  const pin = other.entry.source;
  expect(view.reviewed(pin)).toMatchObject({ archive: true });
  expect(view.reviewed(pin)).not.toHaveProperty("member");
  other.member = "changed.ttf";
  replies.push({});
  expect(await view.acquire(pin, signal)).toMatchObject({
    member: "fonts/Second.ttf",
    entry: { original: blob("member") },
    bytes: Buffer.from("data"),
  });
  expect(requests[0]).toMatchObject({
    servername: "deb.debian.org",
    path: "/debian/pool/main/" + row.path,
  });
});

it("constrains source roots, versions and archive kinds", async () => {
  for (const [source, path] of [
    ["google-fonts", "https://example.org/file.ttf"],
    ["google-fonts", "ofl/../A.ttf"],
    ["google-fonts", "ofl/%2e%2e/A.ttf"],
    ["debian-main", "../non-free/a.deb"],
    ["github-releases", "a/b/releases/download/latest/demo.zip"],
    ["fontsource", "@fontsource/demo@1.2.4/files/a.woff2"],
  ] as const)
    await expect(fetchRow({ ...record(source), path })).rejects.toThrow();
  expect(lookup).not.toHaveBeenCalled();
});

it("re-pins only the reviewed release asset and sends no caller headers", async () => {
  const location =
    "https://release-assets.githubusercontent.com/" + asset + "?signed=1";
  const row = record("github-releases");
  for (const target of [
    location + "#x",
    location.replace("ab-cd", "other"),
    location.replace("https:", "http:"),
    location.replace(".com/", ".com.evil/"),
    "//127.0.0.1/",
  ]) {
    replies.push({ status: 302, headers: { location: target } });
    await expect(fetchRow(row)).rejects.toThrow("Font source unavailable");
  }
  replies.push({ status: 302, headers: { location } }, {});
  await fetchRow(row);
  expect(requests).toHaveLength(7);
  expect(lookup).toHaveBeenCalledTimes(7);
  expect(requests.at(-1)?.headers).toEqual({
    Host: "release-assets.githubusercontent.com",
    "Accept-Encoding": "identity",
    Connection: "close",
  });
});

it("rejects private DNS and changed peers before submitting HTTP", async () => {
  ip = "127.0.0.1";
  await expect(fetchRow(record())).rejects.toThrow();
  ip = publicIp;
  peer = "104.18.32.48";
  await expect(fetchRow(record())).rejects.toThrow();
  expect(requests).toHaveLength(0);
});

it("rejects partial, encoded, oversized and corrupt responses without retry", async () => {
  const bad: Reply[] = [
    { status: 206 },
    { status: 304 },
    { body: "bad" },
    { body: "fake" },
    { body: "data!" },
    { complete: false },
    { headers: { "content-range": "bytes 0-3/5" } },
    { headers: { "content-length": "5" } },
    { headers: { "content-encoding": "gzip" } },
  ];
  for (const reply of bad) {
    replies.push(reply);
    await expect(fetchRow(record())).rejects.toThrow();
  }
  expect(requests).toHaveLength(bad.length);
  expect(sleep).not.toHaveBeenCalled();
});

it("conditions only the same full pin and reuses verified, detached bytes", async () => {
  const row = record("google-fonts");
  const headers = { etag: '"v1"' };
  replies.push(
    { headers },
    { status: 304, body: "", headers },
    { status: 304, body: "", headers },
  );
  (await fetchRow(row)).bytes.fill(0);
  expect((await fetchRow(row)).bytes.toString()).toBe("data");
  expect(requests[1]?.headers).toMatchObject({ "If-None-Match": headers.etag });
  await expect(fetchRow(record("google-fonts", "other"))).rejects.toThrow();
  expect(requests[2]?.headers).not.toHaveProperty("If-None-Match");
});

it("bounds retries, cooldown and rolling starts across views", async () => {
  replies.push(
    { status: 503 },
    {},
    { status: 502 },
    { status: 504 },
    { status: 429, headers: { "retry-after": "60" } },
  );
  await fetchRow(record());
  await expect(fetchRow(record())).rejects.toThrow();
  expect(sleep).toHaveBeenCalledTimes(2);
  await expect(fetchRow(record())).rejects.toThrow();
  await expect(fetchRow(record())).rejects.toThrow();
  expect(requests).toHaveLength(5);
  clock += 60_000;
  for (let i = 0; i < 24; i++) {
    replies.push({});
    await fetchRow(record());
  }
  await expect(fetchRow(record())).rejects.toThrow();
  expect(lookup).toHaveBeenCalledTimes(29);
});

it("honours cancellation, concurrent exclusion and revocation across DNS", async () => {
  const row = record();
  const controller = new AbortController();
  let allowed = true;
  const view = catalogue(row)(() => (allowed ? "acquire" : "hidden"));
  const pending = view.acquire(row.entry.source, controller.signal);
  const concurrent = fetchRow(row);
  controller.abort();
  await expect(concurrent).rejects.toThrow();
  await expect(pending).rejects.toThrow();
  const revoked = view.acquire(row.entry.source, signal);
  allowed = false;
  await expect(revoked).rejects.toThrow();
  expect(requests).toHaveLength(0);
});

it("keeps a multi-face entry whole and leaves ambiguous choices to diagnosis", () => {
  const row = record();
  row.entry.faces.push({
    ...defined(row.entry.faces[0]),
    index: 1,
    weight: 700,
    style: "Bold",
    postScriptName: "Demo-Bold",
  });
  const local = catalogue(row)(() => "read");
  for (const name of ["Demo.ttf", "明朝 É", "Demo-Bold"])
    expect(local.matches(name)).toEqual({
      entries: [row.entry],
      complete: true,
    });
  expect(local.matches("x".repeat(201)).complete).toBe(false);
});

it("sends the reviewed commit path and refuses a redirect to a private peer", async () => {
  const row = record();
  replies.push({});
  await fetchRow(row);
  expect(requests[0]).toMatchObject({
    hostname: publicIp,
    servername: "raw.githubusercontent.com",
    rejectUnauthorized: true,
    path: "/google/fonts/" + row.entry.source.version + "/ofl/demo/A.ttf",
  });
  lookup
    .mockResolvedValueOnce([{ address: publicIp, family: 4 }])
    .mockResolvedValueOnce([{ address: "::1", family: 6 }]);
  replies.push({
    status: 302,
    headers: {
      location:
        "https://release-assets.githubusercontent.com/" + asset + "?signed=1",
    },
  });
  await expect(fetchRow(record("github-releases"))).rejects.toThrow();
  expect(requests).toHaveLength(2);
});

it("fails closed on unexpected fields, excessive pins and inconsistent blob sizes", () => {
  const row = record();
  const extra = { ...row, url: "https://example.org/" };
  const large = record();
  large.entry.source.artifact.size = 32 * 1024 ** 2 + 1;
  const inconsistent = record();
  inconsistent.output = { ...inconsistent.output, size: 1 };
  const unpinned = record();
  unpinned.entry.source.version = "main";
  const noUnpack = record("fontsource");
  noUnpack.output = noUnpack.entry.original;
  for (const invalid of [extra, large, inconsistent, unpinned, noUnpack])
    expect(catalogue(invalid)(() => "read").matches("demo.ttf")).toEqual({
      entries: [],
      complete: false,
    });
});

it("prepares only the requested Google style with exact companion files and local evidence", async () => {
  const { approved, review, bodies } = googleFixture("b".repeat(40));
  const candidate = googleFontFamily(googleFixture().approved()).update(
    approved(),
  );
  const view = candidate.forActor(() => "acquire", true);
  const { record, inspection } = defined(review.styles[1]);
  const { source, license } = record.entry;
  const signal = new AbortController().signal;
  const inspect = vi.fn(
    (filename: string, bytes: Buffer, received: AbortSignal) => {
      expect(received).toBe(signal);
      expect(filename).toBe("Bold.ttf");
      return Promise.resolve({ inspection, bytes });
    },
  );
  replies.push(...bodies.map((body) => ({ body })));
  const result = await view.prepare(source, signal, inspect);
  expect(inspect).toHaveBeenCalledOnce();
  expect(requests.map((request) => request.path)).toEqual(
    ["METADATA.pb", "OFL.txt", "NOTICE", "Bold.ttf"].map(
      (name) => "/google/fonts/" + review.commit + "/ofl/test/" + name,
    ),
  );
  expect(
    requests.every(
      (request) => request.servername === "raw.githubusercontent.com",
    ),
  ).toBe(true);
  expect(result.input).toEqual({ inspection, source, license, version: "1" });
  expect(result.blobs.get(defined(license).evidence.sha256)?.toString()).toBe(
    "Review Bold" + review.commit,
  );
  for (const body of bodies)
    expect(result.blobs.get(blob(body).sha256)?.toString()).toBe(body);
});

it.each([0, 1, 2, 3, 4])(
  "refuses Google response or inspection drift at step %i",
  async (step) => {
    const { approved, review, bodies } = googleFixture();
    const { record, inspection } = defined(review.styles[1]);
    const view = googleFontFamily(approved()).forActor(() => "acquire", true);
    defined(inspection.faces[0]).weight = 400;
    replies.push(
      ...bodies.map((body, i) => ({
        body: step === i ? "X" + body.slice(1) : body,
      })),
    );
    const inspect = vi.fn((_: string, bytes: Buffer) =>
      Promise.resolve({ inspection, bytes }),
    );
    await expect(
      view.prepare(record.entry.source, new AbortController().signal, inspect),
    ).rejects.toThrow();
    expect(requests).toHaveLength(Math.min(step + 1, 4));
    expect(inspect).toHaveBeenCalledTimes(step === 4 ? 1 : 0);
  },
);

it("discards the staged Google family when inspection is cancelled", async () => {
  const { approved, review, bodies } = googleFixture();
  const { record, inspection } = defined(review.styles[1]);
  const view = googleFontFamily(approved()).forActor(() => "acquire", true);
  const controller = new AbortController();
  replies.push(...bodies.map((body) => ({ body })));
  await expect(
    view.prepare(record.entry.source, controller.signal, (_, bytes) => {
      controller.abort(new Error("cancelled during inspection"));
      return Promise.resolve({ inspection, bytes });
    }),
  ).rejects.toThrow("cancelled during inspection");
});

function acquireSource({ row, operation }: ReturnType<typeof sourceFixture>) {
  return catalogue(row)(() => "acquire", operation).acquire(
    row.entry.source,
    signal,
  );
}

it("requires a live Fontsource claim as well as B6 acquisition rights before DNS", async () => {
  const { db } = authority();
  const f = sourceFixture(db, record("fontsource"));
  await expect(fetchRow(f.row)).rejects.toThrow();
  for (const patch of [
    { rendering: true },
    { fromDocument: true },
    { trigger: "render" },
    { trigger: "repair" },
    { adminId: "other" },
    { securityVersion: 2 },
    { reviewSha256: "a".repeat(64) },
  ]) {
    f.operation.current = () => Object.assign({}, f.grant, patch);
    await expect(acquireSource(f)).rejects.toThrow();
  }
  f.operation.current = () => f.grant;
  f.operation.now = () => 20;
  await expect(acquireSource(f)).rejects.toThrow();
  f.operation.now = () => 15;
  await expect(
    catalogue(f.row)(() => "read", f.operation).acquire(
      f.row.entry.source,
      signal,
    ),
  ).rejects.toThrow();
  const absent = new RendererDatabase(":memory:");
  try {
    absent.migrate();
    const other = sourceFixture(absent, record("fontsource"));
    absent.users.insertInvitation({
      id: "owner",
      role: "owner",
      displayName: "Owner",
      createdBy: "test",
      timestamp: "date",
    });
    await expect(acquireSource(other)).rejects.toThrow();
  } finally {
    absent.close();
  }
  expect(lookup).not.toHaveBeenCalled();
});

it.each([false, true])(
  "uses only the reviewed detail and package requests, variable %s",
  async (variable) => {
    const { db } = authority();
    const f = sourceFixture(db, record("fontsource"), variable);
    const headers = { etag: '"tracking"' };
    for (let i = 0; i < 2; i++) {
      replies.push({ body: f.response, headers }, { headers });
      const result = await acquireSource(f);
      expect(result.fontsource?.origin).toEqual({
        source: "fontsource",
        publisher: "unsigned",
        path: f.row.path,
        reviewSha256: f.grant.reviewSha256,
      });
      expect(result.fontsource?.outputBytes.toString()).toBe("lossless");
      expect(result.bytes.toString()).toBe("data");
    }
    expect(requests).toHaveLength(4);
    for (const [index, options] of requests.entries()) {
      const host = index % 2 ? "cdn.jsdelivr.net" : "api.fontsource.org";
      expect(options.servername).toBe(host);
      expect(options.path).toBe(
        index % 2 ? "/npm/" + f.row.path : "/v1/fonts/demo",
      );
      expect(options.headers).toEqual({
        Host: host,
        "Accept-Encoding": "identity",
        Connection: "close",
      });
    }
    expect(f.inspect).toHaveBeenCalledTimes(2);
  },
);

it("rejects redirected, oversized, ambiguous and changed API responses before delivery", async () => {
  const { db } = authority();
  const f = sourceFixture(db, record("fontsource"));
  const { detail, response } = f;
  for (const body of [
    JSON.stringify({ ...detail, npmVersion: "latest" }),
    JSON.stringify({ ...detail, version: "2" }),
    JSON.stringify({ ...detail, variable: true }),
    JSON.stringify({ ...detail, weights: [400, 400] }),
    JSON.stringify({ ...detail, styles: ["italic"] }),
    JSON.stringify({ ...detail, subsets: ["latin-ext"] }),
    JSON.stringify({ ...detail, variants: {} }),
    response.replace("cdn.jsdelivr.net", "cdn.jsdelivr.net.evil"),
    response.replace("{", '{"id":"other",'),
    "{",
  ]) {
    f.approve(body);
    replies.push({ body });
    await expect(acquireSource(f)).rejects.toThrow();
  }
  f.approve(response);
  for (const reply of [
    { body: response + " " },
    { body: response.replace("demo", "fake") },
    {
      status: 302,
      headers: { location: "https://cdn.jsdelivr.net/npm/" + f.row.path },
    },
  ]) {
    replies.push(reply);
    await expect(acquireSource(f)).rejects.toThrow();
  }
  const count = requests.length;
  f.approve("x".repeat(256 * 1024 + 1));
  await expect(acquireSource(f)).rejects.toThrow();
  expect(requests).toHaveLength(count);
  expect(requests.every((r) => r.servername === "api.fontsource.org")).toBe(
    true,
  );
  f.approve(response);
  replies.push(
    { body: response },
    {
      status: 307,
      headers: { location: "https://api.fontsource.org/v1/fonts/demo" },
    },
  );
  await expect(acquireSource(f)).rejects.toThrow();
  expect(requests).toHaveLength(count + 2);
  expect(f.inspect).not.toHaveBeenCalled();
});

it("rechecks the same operation through DNS, receipt and restricted inspection", async () => {
  const { db } = authority();
  const f = sourceFixture(db, record("fontsource"));
  const pending = acquireSource(f);
  f.operation.current = () => undefined;
  await expect(pending).rejects.toThrow();
  expect(requests).toHaveLength(0);
  f.operation.current = () => (requests.length ? undefined : f.grant);
  replies.push({ body: f.response });
  await expect(acquireSource(f)).rejects.toThrow();
  expect(requests).toHaveLength(1);
  f.operation.current = () => f.grant;
  const verify = defined(f.inspect.getMockImplementation());
  f.inspect.mockImplementationOnce(async (...args) => {
    const inspected = await verify(...args);
    f.operation.current = () => undefined;
    return inspected;
  });
  replies.push({ body: f.response }, {});
  await expect(acquireSource(f)).rejects.toThrow();
  expect(f.inspect).toHaveBeenCalledTimes(1);
  expect(db.raw.prepare("SELECT * FROM fontsource_pins").get()).toBeUndefined();
});

it("checks the exact running update and pack redistribution approval", async () => {
  const { db } = authority();
  const f = sourceFixture(db, record("fontsource"));
  const updates = new FontUpdates(db.raw);
  const id = updates.create("owner", "fontsource", "demo");
  const op = "updop_test";
  const grant = {
    operationId: op,
    reviewSha256: f.grant.reviewSha256,
    rendering: false,
    fromDocument: false,
  } as const;
  f.operation.current = () => ({
    ...grant,
    trigger: "enabled-update",
    ownerId: "owner",
  });
  await expect(acquireSource(f)).rejects.toThrow();
  updates.configure(id, 0, {
    enabled: true,
    normal: true,
    security: false,
    pin: null,
  });
  updates.start(id, 1, {
    id: op,
    type: "automatic-apply",
    priority: "normal",
    pin: f.row.entry.source,
  });
  replies.push({ body: f.response }, {});
  await acquireSource(f);
  updates.fail(op, "cancelled");
  await expect(acquireSource(f)).rejects.toThrow();
  f.operation.current = () => ({ ...grant, trigger: "pack-build" });
  await expect(acquireSource(f)).rejects.toThrow();
  expect(requests).toHaveLength(2);
  const row = record("fontsource");
  defined(row.entry.license).rights.redistributeInPack = "allow";
  const pack = sourceFixture(db, row);
  pack.operation.current = () => ({
    ...grant,
    trigger: "pack-build",
    reviewSha256: pack.grant.reviewSha256,
  });
  replies.push({ body: pack.response }, {});
  await acquireSource(pack);
  expect(requests).toHaveLength(4);
});

it("pins only inspected originals and rejects a re-reviewed replacement across restarts and item IDs", async () => {
  const store = authority();
  const f = sourceFixture(store.db, record("fontsource"));
  const verify = defined(f.inspect.getMockImplementation());
  f.inspect.mockImplementationOnce(async (...args) => ({
    ...(await verify(...args)),
    bytes: Buffer.from("changed"),
  }));
  replies.push({ body: f.response }, {});
  await expect(acquireSource(f)).rejects.toThrow();
  expect(
    store.db.raw.prepare("SELECT * FROM fontsource_pins").get(),
  ).toBeUndefined();
  replies.push({ body: f.response }, {});
  await acquireSource(f);
  store.restart();
  const row = record("fontsource", "alias");
  row.entry.source.artifact = row.entry.original = blob("fake");
  const changed = sourceFixture(store.db, row);
  await expect(acquireSource(changed)).rejects.toThrow();
  expect(requests).toHaveLength(4);
  expect(store.db.raw.prepare("SELECT * FROM fontsource_pins").all()).toEqual([
    {
      path: f.row.path,
      origin: "fontsource",
      publisher: "unsigned",
      ...blob("data"),
      review_sha256: f.grant.reviewSha256,
    },
  ]);
  expect(() => store.db.raw.exec("DELETE FROM fontsource_pins")).toThrow();
  expect(() =>
    store.db.raw.exec("UPDATE fontsource_pins SET size=5"),
  ).toThrow();
});

it("blocks before DNS and at binding, then accepts one audited confirmation from two writers", async () => {
  const store = authority();
  const { db } = store;
  const root = dirname(store.path);
  const f = sourceFixture(db, record("fontsource"));
  const verify = defined(f.inspect.getMockImplementation());
  const other = store.open();
  try {
    bindInspectedFontsource(
      db.raw,
      f.row.path.replace("@1.2.3/", "@1.2.2/"),
      blob("old"),
      f.grant.reviewSha256,
      () => true,
    );
    f.inspect.mockImplementationOnce(async (...args) => {
      const result = await verify(...args);
      other.raw.exec("UPDATE fontsource_continuity SET paused=1");
      return result;
    });
    replies.push({ body: f.response }, {});
    await expect(acquireSource(f)).rejects.toThrow();
    lookup.mockClear();
    await expect(acquireSource(f)).rejects.toThrow();
    expect(lookup).not.toHaveBeenCalled();
    expect(
      db.raw
        .prepare("SELECT path FROM fontsource_pins WHERE path=?")
        .get(f.row.path),
    ).toBeUndefined();
    const actor = {
      type: "user" as const,
      userId: "owner",
      id: "owner",
      securityVersion: 1,
    };
    const operation = { db, root, signal, current: () => actor };
    const preview = () => previewFontsourceConfirmation(operation);
    const confirm = (token: string) =>
      confirmFontsourceContinuity(operation, token);
    await expect(
      previewFontsourceConfirmation({ ...operation, current: () => undefined }),
    ).rejects.toThrow();
    await expect(
      previewFontsourceConfirmation({
        ...operation,
        current: () => ({ ...actor, type: "admin_key", id: "missing" }),
      }),
    ).rejects.toThrow();
    db.raw.exec("UPDATE users SET role='user'");
    await expect(preview()).rejects.toThrow();
    db.raw.exec("UPDATE users SET role='owner'");
    const absent = await preview();
    mkdirSync(join(root, "fonts"));
    const path = join(root, "fonts", blob("old").sha256);
    writeFileSync(path, "bad");
    await expect(preview()).rejects.toThrow();
    writeFileSync(path, "old");
    await expect(confirm(absent)).rejects.toThrow();
    let checks = 0;
    await expect(
      confirmFontsourceContinuity(
        {
          ...operation,
          current: () => {
            if (++checks === 2) {
              writeFileSync(path + ".replacement", "bad");
              renameSync(path + ".replacement", path);
            }
            return actor;
          },
        },
        await preview(),
      ),
    ).rejects.toThrow();
    expect(checks).toBe(2);
    writeFileSync(path, "old");
    const token = await preview();
    other.raw.exec("UPDATE users SET security_version=2");
    await expect(confirm(token)).rejects.toThrow();
    actor.securityVersion = 2;
    await expect(confirm(token)).rejects.toThrow();
    const current = await preview();
    db.raw.exec(`CREATE TEMP TRIGGER reject_audit BEFORE INSERT ON audit_logs
      BEGIN SELECT RAISE(ABORT,'audit failed'); END`);
    await expect(confirm(current)).rejects.toThrow(/audit failed/);
    db.raw.exec("DROP TRIGGER reject_audit");
    expect(await preview()).toBe(current);
    const results = await Promise.allSettled([
      confirm(current),
      confirmFontsourceContinuity({ ...operation, db: other }, current),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    await expect(confirm(current)).rejects.toThrow();
    expect(
      db.raw
        .prepare(
          `SELECT actor_type,actor_id,result FROM audit_logs
      WHERE action='fontsource.continuity.confirmed'`,
        )
        .all(),
    ).toEqual([{ actor_type: "user", actor_id: "owner", result: "success" }]);
    f.operation.current = () => ({ ...f.grant, securityVersion: 2 });
    replies.push({ body: f.response }, {});
    await acquireSource(f);
    expect(
      db.raw
        .prepare("SELECT sha256 FROM fontsource_pins WHERE path=?")
        .get(f.row.path),
    ).toEqual({ sha256: f.row.entry.original.sha256 });
  } finally {
    other.close();
  }
});

it("does not overwrite another writer winning during inspection", async () => {
  const store = authority();
  const other = store.open();
  const f = sourceFixture(store.db, record("fontsource"));
  const verify = defined(f.inspect.getMockImplementation());
  f.inspect.mockImplementationOnce(async (...args) => {
    const result = await verify(...args);
    bindInspectedFontsource(
      other.raw,
      f.row.path,
      blob("race"),
      "a".repeat(64),
      () => true,
    );
    return result;
  });
  try {
    replies.push({ body: f.response }, {});
    await expect(acquireSource(f)).rejects.toThrow();
    expect(
      store.db.raw.prepare("SELECT sha256,size FROM fontsource_pins").get(),
    ).toEqual(blob("race"));
  } finally {
    other.close();
  }
});
