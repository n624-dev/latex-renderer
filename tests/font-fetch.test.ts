import {
  lookup,
  network,
  publicAddress,
  replies,
  requests,
  sent,
  type Reply,
} from "./fixtures/font-provider.js";
import {
  RendererSourceStore,
  zipFiles,
  createPersonalFontTool,
  type PersonalFontIdentity,
} from "../packages/renderer-core/src/index.js";
import {
  fontToolScopes,
  localFontPreparationScopes,
} from "../packages/contracts/src/index.js";
import { fontSourceSchema } from "../packages/contracts/src/font-supply.js";
import {
  remoteFontFixture,
  remoteFontRoutes,
} from "./helpers/remote-personal-fonts.js";
import { startFontServices } from "../apps/admin-api/src/services/font-startup.js";
import { fontInputs } from "../apps/admin-api/src/services/font-inputs.js";
import { UpdateManagerClient } from "../apps/admin-api/src/services/update-manager.js";
import { idle, tick, day } from "./fixtures/scheduled-font-update.js";
import { fontObservations } from "../apps/admin-api/src/services/font-observations.js";
import { responseContract } from "./helpers/openapi-response.js";
import {
  includeDebianInAdapterTest,
  transferFixture,
} from "./helpers/font-transfer.js";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { afterEach, beforeEach, expect, it, vi, onTestFinished } from "vitest";
import { DEFAULT_RESOURCE_LIMITS, sha256Hex } from "@latex-renderer/shared";
import {
  validateFontSelection,
  FontUpdates,
  RendererDatabase,
  readFontLookup,
  fontFetchPolicyKey,
} from "@latex-renderer/database";
import {
  inspectionFrame,
  verifyFontInspection,
  planFetchedFont,
} from "@latex-renderer/database/font-handoff";
import { verifyCleartextSignature } from "../deploy/scripts/verify-detached.mjs";
import { fontBackupRows } from "../deploy/scripts/backup-boundary.mjs";
import { RendererFontStore } from "../packages/renderer-core/src/font-store.js";
import { inspectStructure } from "../packages/renderer-core/src/font-structure.js";
import {
  externalFontFetch,
  type FontAcquisition,
} from "../packages/renderer-core/src/font-fetch.js";
import { withFontFetch } from "../packages/renderer-core/src/font-fetch-transport.js";
import { defined } from "./helpers/assert-defined.js";
import { debianFixture } from "./helpers/debian-font.js";
import { fontUpdateWorker, registration } from "./helpers/font-evidence.js";
import { authority } from "./helpers/fontsource.js";
import { identity } from "./helpers/web-font.js";
import { localFontTool } from "./helpers/local-font-tool.js";

vi.mock("../deploy/scripts/verify-detached.mjs", () => ({
  verifyCleartextSignature: vi.fn(),
  verifyDetachedSignature: vi.fn(),
}));
let clock = 0;
const data = Buffer.from("opaque");
const json = (value: unknown) => ({ body: Buffer.from(JSON.stringify(value)) });
const frame = (bytes: Buffer) =>
  Buffer.from(
    inspectionFrame(
      "ttf",
      identity(bytes),
      JSON.parse(registration().faces) as unknown[],
    ),
  );
function owner() {
  return {
    signal: new AbortController().signal,
    current: vi.fn(() => true),
    accepts: vi.fn<FontAcquisition["accepts"]>(() => true),
    inspect: vi.fn<FontAcquisition["inspect"]>((_, bytes) =>
      Promise.resolve(frame(bytes)),
    ),
  };
}
beforeEach(() => {
  clock += 120000;
  vi.spyOn(performance, "now").mockImplementation(() => clock);
});
afterEach(() => {
  vi.restoreAllMocks();
});

it.each(["user", "admin"] as const)(
  "rejects Debian queries and exact packages before any lookup for %s even with trust",
  async (role) => {
    const f = await transferFixture(role);
    f.deps.fontFamilyIntake = { debian: debianFixture(Date.now()).policy };
    f.policy();
    for (const scope of role === "admin"
      ? ["private", "shared"]
      : ["private"]) {
      const response = await f.request("GET", "families?scope=" + scope);
      expect(response.status).toBe(200);
      const page = (await response.json()) as { providers: string[] };
      expect(page.providers).toContain("google-fonts");
      expect(page.providers).not.toContain("debian-main");
      for (const request of [
        debian,
        { source: "debian-main", query: "axis" },
      ]) {
        const rejected = await f.request("POST", "transfers", {
          scope,
          request,
        });
        expect(rejected.status).toBe(400);
      }
    }
    expect(lookup).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
    expect(f.fetched).not.toHaveBeenCalled();
    expect(f.db.fonts.list("alice")).toEqual([]);
  },
);

it.each(["github-releases", "debian-main"] as const)(
  "stores only the stable %s lookup after a browser search",
  async (source) => {
    const f = await transferFixture();
    f.policy();
    if (source === "github-releases") {
      githubList();
      release();
    } else {
      includeDebianInAdapterTest();
      const now = Math.floor(Date.now() / 1000) * 1000;
      const member = "usr/share/fonts/Test.ttf";
      const fixture = debianFixture(now, "amd64", "all", member, data);
      const { signed } = signedDebian(fixture, now);
      signed();
      const bytes = defined(replies[0]).body;
      f.deps.fontFamilyIntake = {
        debian: {
          ...fixture.policy,
          localRelease: () =>
            Promise.resolve({
              inRelease: { path: "dists/fixture/InRelease", bytes },
            }),
          packages: () => Promise.resolve(fixture.metadata().packages),
        },
      };
      replies.push({ body: fixture.file.bytes });
      f.fetched.mockResolvedValueOnce(archive(fixture.file.bytes, member));
    }
    const response = await f.request("POST", "transfers", {
      scope: "private",
      request: {
        source,
        query: source === "github-releases" ? github.repository : "AXIS",
      },
    });
    expect(response.status).toBe(202);
    const { transferId } = (await response.json()) as { transferId: string };
    await f.status(transferId, "choose");
    if (source === "debian-main") expect(sent).toEqual([]);
    expect(
      (
        await f.request("POST", "transfers/" + transferId + "/selection", {
          index: 0,
        })
      ).status,
    ).toBe(202);
    await f.processNext();
    await f.processNext();
    await f.status(transferId, "added");
    expect(savedLookups(f.db)).toEqual([
      source === "github-releases" ? { source, repositoryId: 45 } : debian,
    ]);
  },
  15000,
);

const github = {
  source: "github-releases",
  repository: "Example/Demo",
  repositoryId: 45,
  releaseId: 23,
  assetId: 91,
} as const;
const fontsource = {
  source: "fontsource",
  id: "demo",
  version: "1.2.3",
  subset: "latin",
  weight: 400,
  style: "normal",
  format: "woff2",
} as const;
const debian = { source: "debian-main", packageName: "fonts-axis" } as const;
const enabled = [
  github.source,
  fontsource.source,
  "google-fonts",
  debian.source,
] as const;
function savedLookups(db: RendererDatabase) {
  return db.raw
    .prepare(
      "SELECT operation_id FROM font_family_lookups ORDER BY operation_id",
    )
    .all()
    .map(({ operation_id }) => readFontLookup(db.raw, String(operation_id)));
}
const api = "https://api.github.com/repos/Example/Demo/releases/";
function release(bytes = data, change: object = {}, name = "Example.ttf") {
  replies.push(
    json({ id: 45, full_name: github.repository, private: false }),
    json({
      id: 23,
      url: api + "23",
      immutable: true,
      draft: false,
      prerelease: false,
      tag_name: "v1.0",
      assets: [
        {
          id: 91,
          state: "uploaded",
          url: api + "assets/91",
          name,
          size: bytes.length,
          digest: "sha256:" + sha256Hex(bytes),
        },
      ],
      ...change,
    }),
    { body: bytes },
  );
}

it("defaults off and rejects foreign sources, paths, URLs and extra fields before DNS", async () => {
  const actor = owner();
  await expect(externalFontFetch().acquire(actor, github)).rejects.toThrow();
  await expect(
    externalFontFetch({ enabled: ["fontsource"] }).refreshGoogle(actor),
  ).rejects.toThrow();
  const source = externalFontFetch({
    enabled,
    fontsource: authority().db.raw,
    debian: debianFixture(Date.now()).policy,
  });
  const extra = { ...github, url: "https://example.com/" };
  for (const id of [
    extra,
    { ...github, repository: "../demo" },
    { ...github, assetId: 1.5 },
    { ...fontsource, version: "latest" },
    { ...fontsource, subset: "x%2fy" },
    { ...fontsource, id: "https://localhost" },
    { ...debian, packageName: "fonts-../test" },
  ])
    await expect(source.acquire(actor, id)).rejects.toThrow();
  expect(lookup).not.toHaveBeenCalled();
});

it("resolves each request separately and stops if a later answer is private", async () => {
  release();
  defined(replies[0]).onRead = () => {
    network.address = "192.168.0.15";
  };
  await expect(
    externalFontFetch({ enabled }).acquire(owner(), github),
  ).rejects.toThrow();
  expect(lookup).toHaveBeenCalledTimes(2);
  expect(sent).toEqual(["/repos/Example/Demo"]);
});

it("respects the shared request budget and the origin retry delay", async () => {
  const service = externalFontFetch({ enabled });
  replies.push({ status: 429, headers: { "retry-after": "10" }, body: data });
  for (let i = 0; i < 2; i++)
    await expect(service.acquire(owner(), github)).rejects.toThrow();
  expect(sent).toHaveLength(1);
  clock += 10001;
  for (let i = 1; i < 24; i++) {
    replies.push({ status: 403, body: data });
    await expect(service.acquire(owner(), github)).rejects.toThrow();
  }
  const stop = new AbortController();
  const progress = vi.fn((state: string) => {
    if (state === "waiting") stop.abort();
  });
  await expect(
    service.acquire({ ...owner(), signal: stop.signal, progress }, github),
  ).rejects.toThrow();
  expect(progress).toHaveBeenCalledWith("waiting");
  expect(sent).toHaveLength(24);
});

it.each([
  "10.1.1.1",
  "127.0.0.1",
  "169.254.169.254",
  "fc00::1",
  "::1",
  "::ffff:127.0.0.1",
])("does not connect to %s", async (ip) => {
  network.address = ip;
  await expect(
    externalFontFetch({ enabled }).acquire(owner(), github),
  ).rejects.toThrow();
  expect(requests).toHaveLength(0);
});
it("checks the authorized TLS socket and exact peer before sending HTTP", async () => {
  const source = externalFontFetch({ enabled });
  network.peer = "104.18.32.48";
  await expect(source.acquire(owner(), github)).rejects.toThrow();
  network.peer = publicAddress;
  network.authorized = false;
  await expect(source.acquire(owner(), github)).rejects.toThrow();
  expect(requests).toHaveLength(2);
  expect(sent).toEqual([]);
  expect(requests[0]).toMatchObject({
    hostname: publicAddress,
    servername: "api.github.com",
    port: 443,
    rejectUnauthorized: true,
    agent: false,
  });
  expect(typeof requests[0]?.checkServerIdentity).toBe("function");
});

it("accepts a direct immutable release once verified, without any license or review", async () => {
  release();
  const service = externalFontFetch({ enabled });
  const actor = owner();
  const result = await service.acquire(actor, github);
  expect(result.pin.artifact).toEqual(identity(data));
  expect(result.files[0]?.inspection.original).toEqual(identity(data));
  expect(actor.accepts).toHaveBeenCalledWith(
    result.pin,
    result.evidence,
    result.inspectionSha256,
  );
  const { inputs, readBlob, check } = result.registration();
  expect(inputs).toEqual([
    {
      inspection: result.files[0]?.inspection,
      source: result.pin,
      version: "v1.0",
      license: null,
    },
  ]);
  expect(readBlob(sha256Hex(data))).toEqual(data);
  expect(() => readBlob(sha256Hex("other"))).toThrow();
  defined(inputs[0]).source.version = "changed";
  expect(check).toThrow();
  expect(() => readBlob(sha256Hex(data))).toThrow();
  expect(actor.inspect).toHaveBeenCalledTimes(1);
  expect(requests[2]?.headers).toMatchObject({
    Accept: "application/octet-stream",
    Host: "api.github.com",
  });
  expect(sent[2]).toBe("/repos/Example/Demo/releases/assets/91");
  release(Buffer.from("change"));
  await expect(service.acquire(actor, github)).rejects.toThrow();
  expect(actor.inspect).toHaveBeenCalledTimes(1);
});

it("rechecks the provider, pin, bytes, faces and current owner at registration", async () => {
  const actor = owner();
  const service = externalFontFetch({ enabled });
  release();
  const result = await service.acquire(actor, github);
  const file = defined(result.files[0]);
  const face = defined(file.inspection.faces[0]);
  const original = result.pin.itemId;
  result.pin.itemId = "unrelated";
  expect(() => result.registration()).toThrow();
  result.pin.itemId = original;
  if (result.evidence.source !== "github-releases")
    throw new Error("Missing release");
  result.evidence.repositoryId++;
  expect(() => result.registration()).toThrow();
  result.evidence.repositoryId--;
  face.family = "Replacement";
  expect(() => result.registration()).toThrow();
  face.family = "Test";
  const stage = result.registration();
  result.evidence.repositoryId++;
  expect(stage.check).toThrow();
  expect(() => stage.readBlob(sha256Hex(data))).toThrow();
  result.evidence.repositoryId--;
  result.artifactBytes.fill(1);
  expect(stage.check).toThrow();
  expect(() => stage.readBlob(sha256Hex(data))).toThrow();
  expect(() => result.registration()).toThrow();
  data.copy(result.artifactBytes);
  actor.accepts.mockReturnValue(false);
  expect(() => result.registration()).toThrow();
});

it("keeps a fetched collection private until every pinned face loads and preserves its evidence across restart", async () => {
  const authorityStore = authority();
  const { db, path } = authorityStore;
  const root = dirname(path);
  const store = new RendererFontStore(db, root, 2 ** 24, 0);
  const bytes = readFileSync("tests/fixtures/managed-fonts/Pair.ttc");
  const actor = owner();
  release(bytes, {}, "Pair.ttc");
  const faces = inspectStructure("ttc", bytes);
  expect(faces).toHaveLength(2);
  actor.inspect.mockResolvedValueOnce(
    Buffer.from(inspectionFrame("ttc", identity(bytes), faces)),
  );
  const transfer = await externalFontFetch({ enabled }).acquire(actor, github);
  const { pin } = transfer;
  expect(transfer.registration().inputs).toHaveLength(1);
  expect(() => transfer.selectGroup(["ProofTTCFirst"])).toThrow();
  expect(transfer.selectFamily("ProofTTCFirst").names).toEqual([
    "ProofTTCFirst",
    "ProofTTCSecond",
  ]);
  expect(transfer.choices).toHaveLength(1);
  expect(transfer.selectGroup().names).toEqual([
    "ProofTTCFirst",
    "ProofTTCSecond",
  ]);
  expect(
    transfer.selectGroup(["ProofTTCFirst", "ProofTTCSecond"]).inputs,
  ).toHaveLength(1);
  const registration = transfer.registration([
    "ProofTTCFirst",
    "ProofTTCSecond",
  ]);
  const updates = new FontUpdates(db.raw);
  const target = updates.create("owner", pin.source, pin.itemId);
  updates.configure(target, 0, {
    enabled: true,
    normal: false,
    security: false,
    pin,
  });
  const id = "updop_fetched";
  updates.start(target, 1, { id, type: "apply", priority: "normal", pin });
  const stage = (read = registration.readBlob) =>
    store.stageUpdate(
      "owner",
      id,
      registration.inputs,
      read,
      actor.signal,
      () => {
        registration.check();
        return true;
      },
    );
  const second = defined(defined(transfer.files[0]).inspection.faces[1]);
  const original = second.fsType;
  second.fsType ^= 2;
  await expect(stage()).rejects.toThrow();
  second.fsType = original;
  await expect(stage(() => Buffer.alloc(bytes.length))).rejects.toThrow();
  expect(db.raw.prepare("SELECT id FROM font_versions").all()).toEqual([]);
  expect(db.jobs.storageUsageForUser("owner")).toBe(0);
  const fontId = defined((await stage())[0]);
  expect(store.list("owner")).toEqual([]);
  const request = {
    id,
    revision: 2,
    action: "activate",
    expectedActive: null,
  } as const;
  const worker = fontUpdateWorker();
  await expect(
    updates.switchSelection(root, request, {
      ...worker,
      async loadAndVerify(...args) {
        const reply = await worker.loadAndVerify(...args);
        reply.loaded.pop();
        return reply;
      },
    }),
  ).rejects.toThrow();
  expect(store.list("owner")).toEqual([]);
  await updates.switchSelection(root, request, worker);
  authorityStore.restart();
  const restored = authorityStore.db;
  expect(restored.fonts.inspect("owner", fontId)).toMatchObject({
    faces,
    licenseName: "",
    licenseText: "",
    version: pin.version,
    scope: "private",
  });
  expect(restored.fonts.rights("owner", fontId).record).toMatchObject({
    source: pin,
    license: null,
    original: pin.artifact,
    output: pin.artifact,
  });
  expect(fontBackupRows(restored.raw)).toEqual([
    { ...pin.artifact, storagePath: "fonts/" + pin.artifact.sha256 },
  ]);
});

it.each(["cancellation", "expiry", "revocation"])(
  "stops a detached storage reader after %s",
  async (reason) => {
    release();
    const controller = new AbortController();
    const actor = { ...owner(), signal: controller.signal };
    const service = externalFontFetch({ enabled });
    const result = await service.acquire(actor, github);
    const { readBlob, check } = result.registration();
    const hash = sha256Hex(data);
    expect(readBlob(hash)).toEqual(data);
    if (reason === "cancellation") controller.abort();
    else if (reason === "expiry") clock += 120001;
    else actor.accepts.mockReturnValue(false);
    expect(check).toThrow();
    expect(() => readBlob(hash)).toThrow();
  },
);

it("refuses a different face for an already inspected artifact", async () => {
  const service = externalFontFetch({ enabled });
  const actor = owner();
  release();
  await service.acquire(actor, github);
  release();
  actor.inspect.mockResolvedValueOnce(
    Buffer.from(frame(data).toString().replace('"Test"', '"Different"')),
  );
  await expect(service.acquire(actor, github)).rejects.toThrow();
});

const assetHost = "release-assets.githubusercontent.com";
const assetPath =
  "/github-production-release-asset/45/abcdef-1234?sig=temporary%2Bvalue";
const location = "https://" + assetHost + assetPath;
function redirect(target = location): Reply {
  return {
    status: 302,
    body: Buffer.alloc(0),
    headers: {
      location: target,
      "content-length": "0",
      "set-cookie": "session=private",
    },
  };
}
function redirectedRelease(next: Reply = { body: data }) {
  release();
  replies.splice(2, 1, redirect(), next);
}

it("pins the release host independently and keeps the signed path out of evidence", async () => {
  redirectedRelease();
  const second = "104.18.32.48";
  defined(replies[2]).onRead = () => {
    network.peer = network.address = second;
  };
  const result = await externalFontFetch({ enabled }).acquire(owner(), github);
  expect(result.pin.artifact).toEqual(identity(data));
  expect(result.files[0]?.inspection.original).toEqual(identity(data));
  expect(lookup).toHaveBeenCalledTimes(4);
  expect(requests[3]).toMatchObject({
    hostname: second,
    servername: assetHost,
    port: 443,
    path: assetPath,
    rejectUnauthorized: true,
  });
  expect(requests[3]?.headers).toEqual({
    Host: assetHost,
    Accept: "application/octet-stream",
    "User-Agent": "latex-renderer",
    "Accept-Encoding": "identity",
    Connection: "close",
  });
  expect(requests[3]?.auth).toBeUndefined();
  expect(
    JSON.stringify([result.pin, result.evidence, result.registration().inputs]),
  ).not.toContain("temporary");
});

it("counts both requests and discards a chunked redirect body", async () => {
  await withFontFetch(
    new AbortController().signal,
    () => true,
    async (session) => {
      for (let i = 0; i < 65; i++) {
        if (i === 24 || i === 48) clock += 60000;
        replies.push({ body: data });
        await session.get("github", "/bounded", data.length);
      }
      replies.push({
        ...redirect(),
        body: Buffer.from("moved"),
        headers: { location, "transfer-encoding": "chunked" },
      });
      await expect(
        session.get(
          "github",
          "/repos/Example/Demo/releases/assets/91",
          1024,
          data.length,
          { repositoryId: 45 },
        ),
      ).rejects.toMatchObject({ code: "FONT_FETCH_SIZE" });
    },
  );
  expect(lookup).toHaveBeenCalledTimes(66);
});

it.each([
  location.replace("https:", "http:"),
  location.replace(assetHost, assetHost + ".example.org"),
  location.replace(assetHost, "sub." + assetHost),
  location.replace(assetHost, assetHost + ":444"),
  location.replace(assetHost, "user:pass@" + assetHost),
  location.replace("/45/", "/46/"),
  location + "#fragment",
  assetPath,
  location + "x".repeat(4096),
])(
  "rejects an untrusted asset destination before DNS (case %#)",
  async (target) => {
    release();
    replies[2] = redirect(target);
    await expect(
      externalFontFetch({ enabled }).acquire(owner(), github),
    ).rejects.toMatchObject({ code: "FONT_FETCH_UNSAFE" });
    expect(lookup).toHaveBeenCalledTimes(3);
  },
);

it.each<Partial<Reply>>([
  { locations: [location, location] },
  { status: 307 },
  { complete: false },
  { headers: { location, "content-length": "65537" } },
  { headers: { location, "content-encoding": "gzip", "content-length": "0" } },
])(
  "checks the first response before following an asset redirect (case %#)",
  async (change) => {
    release();
    replies[2] = { ...redirect(), ...change };
    await expect(
      externalFontFetch({ enabled }).acquire(owner(), github),
    ).rejects.toThrow();
    expect(lookup).toHaveBeenCalledTimes(3);
  },
);

it.each<Reply>([
  redirect(),
  { body: data, complete: false },
  { body: Buffer.from("forged") },
  { body: Buffer.from("short") },
  { body: Buffer.from("opaque!"), headers: { "transfer-encoding": "chunked" } },
  {
    body: data,
    onRead() {
      throw new Error(location);
    },
  },
])(
  "rejects a second redirect or invalid asset without exposing the URL (case %#)",
  async (next) => {
    redirectedRelease(next);
    const actor = owner();
    const attempt = externalFontFetch({ enabled }).acquire(actor, github);
    await expect(attempt).rejects.toThrow();
    await expect(attempt).rejects.not.toThrow(/temporary|githubusercontent/);
    expect(sent).toHaveLength(4);
    expect(actor.inspect).not.toHaveBeenCalled();
  },
);

it.each(["private", "peer", "timeout", "permission"])(
  "rechecks %s after the API response",
  async (reason) => {
    redirectedRelease();
    const actor = owner();
    defined(replies[2]).onRead = () => {
      if (reason === "private") network.address = "127.0.0.1";
      if (reason === "peer") network.peer = "104.18.32.48";
      if (reason === "timeout") clock += 300000;
      if (reason === "permission") actor.current.mockReturnValue(false);
    };
    await expect(
      externalFontFetch({ enabled }).acquire(actor, github),
    ).rejects.toThrow();
    expect(sent).toHaveLength(3);
  },
);

it.each([
  "github",
  "google",
  "raw",
  "debian",
  "manifest",
  "fontsourceApi",
  "fontsource",
] as const)("refuses redirects for %s outside the asset API", async (host) => {
  replies.push(redirect());
  await expect(
    withFontFetch(
      new AbortController().signal,
      () => true,
      (session) =>
        session.get(host, "/metadata", 1024, undefined, host !== "github"),
    ),
  ).rejects.toMatchObject({ code: "FONT_FETCH_UNSAFE" });
  expect(lookup).toHaveBeenCalledTimes(1);
});

it.each<Partial<Reply>>([
  redirect("https://release-assets.githubusercontent.com/asset"),
  { status: 307, headers: { location: "https://127.0.0.1/" } },
  { status: 206 },
  { complete: false },
  { body: Buffer.from("opaque!") },
  { headers: { "content-length": "5" } },
  { headers: { "content-encoding": "gzip" } },
  { headers: { "transfer-encoding": "chunked" }, body: Buffer.from("short") },
  { body: Buffer.from("forged") },
])("stops on redirect, truncation or substitution %j", async (change) => {
  release();
  Object.assign(defined(replies[2]), change);
  const actor = owner();
  await expect(
    externalFontFetch({ enabled }).acquire(actor, github),
  ).rejects.toThrow();
  expect(sent).toHaveLength(3);
  expect(actor.inspect).not.toHaveBeenCalled();
});
it.each([
  { immutable: false },
  { id: 22 },
  { draft: true },
  { assets: Array<null>(257).fill(null) },
])("rejects mutable, ambiguous and excessive releases", async (change) => {
  release(data, change);
  await expect(
    externalFontFetch({ enabled }).acquire(owner(), github),
  ).rejects.toThrow();
  expect(sent).toHaveLength(2);
});
it("rejects duplicate JSON keys, excessive lengths and partial framing", async () => {
  const source = externalFontFetch({ enabled });
  for (const reply of [
    {
      body: Buffer.from(
        '{"id":0,"\\u0069d":45,"private":false,"full_name":"Example/Demo"}',
      ),
    },
    { body: data, headers: { "content-length": "262145" } },
    { body: data, headers: {} },
  ]) {
    replies.push(reply);
    await expect(source.acquire(owner(), github)).rejects.toThrow();
  }
  expect(sent).toHaveLength(3);
});

it("checks time and cancellation while reading and ownership after inspection", async () => {
  const service = externalFontFetch({ enabled });
  const controller = new AbortController();
  for (const onRead of [
    () => {
      clock += 30001;
    },
    () => controller.abort(),
  ]) {
    replies.push({ body: data, onRead });
    await expect(
      service.acquire({ ...owner(), signal: controller.signal }, github),
    ).rejects.toThrow();
  }
  const actor = owner();
  release();
  actor.inspect.mockImplementationOnce((_, bytes) => {
    actor.current.mockReturnValue(false);
    return Promise.resolve(frame(bytes));
  });
  await expect(service.acquire(actor, github)).rejects.toThrow();
  expect(actor.inspect).toHaveBeenCalledOnce();
});
it("rejects altered inspection input and frames and conflicting stored pins", async () => {
  const actor = owner();
  const service = externalFontFetch({ enabled });
  actor.inspect
    .mockImplementationOnce((_, bytes) => {
      bytes.fill(0);
      return Promise.resolve(frame(data));
    })
    .mockResolvedValueOnce(frame(Buffer.from("wrong")));
  for (let i = 0; i < 3; i++) {
    release();
    if (i === 2) actor.accepts.mockReturnValue(false);
    await expect(service.acquire(actor, github)).rejects.toThrow();
  }
  expect(actor.inspect).toHaveBeenCalledTimes(2);
});

function fontsourceDownload() {
  const name = "/files/demo-latin-400-normal.woff2";
  const file = {
    name,
    size: data.length,
    hash: createHash("sha256").update(data).digest("base64"),
  };
  const path = "@fontsource/demo@1.2.3" + name;
  const url = { woff2: "https://cdn.jsdelivr.net/npm/" + path };
  const api = {
    id: "demo",
    family: "Test",
    version: "1",
    npmVersion: "1.2.3",
    styles: ["normal"],
    subsets: ["latin"],
    variable: false,
    weights: [400],
    variants: { "400": { normal: { latin: { url } } } },
  };
  const output = Buffer.from("sfnt");
  const header = [
    "1",
    "woff2",
    data.length,
    sha256Hex(data),
    process.versions.node,
    process.versions.brotli,
    "ttf",
    "1:" + sha256Hex("glyph"),
  ].join(" ");
  const response = Buffer.concat([
    Buffer.from(header + "\n"),
    frame(output),
    Buffer.from("\n"),
    output,
  ]);
  return { name, file, api, output, response };
}

it("rejects a Fontsource CDN alias without packages.static before dispatch even with a matching npm manifest", async () => {
  const f = await transferFixture("admin");
  f.policy();
  const { api, file } = fontsourceDownload();
  api.variants["400"].normal.latin.url.woff2 =
    "https://cdn.jsdelivr.net/fontsource/fonts/demo@1.2.3/latin-400-normal.woff2";
  replies.push(json([api]), json(api), json({ files: [file] }));
  const response = await f.request("POST", "transfers", {
    scope: "shared",
    request: { source: "fontsource", query: "Test" },
  });
  const { transferId } = (await response.json()) as { transferId: string };
  await f.status(transferId, "choose");
  const selected = await f.request(
    "POST",
    "transfers/" + transferId + "/selection",
    { index: 0, subset: "latin" },
  );
  expect(selected.status).toBe(202);
  expect(await f.status(transferId, "failed")).toMatchObject({
    error: "FONT_FETCH_UNSAFE",
  });
  expect(sent).toEqual([
    "/v1/fonts",
    "/v1/fonts/demo",
    "/v1/package/npm/@fontsource/demo@1.2.3/flat",
  ]);
  expect(f.fetched).not.toHaveBeenCalled();
});

it("binds the Abel CDN variant to its static package and downloads only the pinned npm file", async () => {
  const actor = owner();
  const service = externalFontFetch({
    enabled,
    fontsource: authority().db.raw,
  });
  const input = { ...fontsource, id: "abel", version: "6.0.0" };
  const { api, file, response } = fontsourceDownload();
  const url =
    "https://cdn.jsdelivr.net/fontsource/fonts/abel@6.0.0/latin-400-normal.woff2";
  const detail = (woff2: string, packages: object | undefined) => ({
    ...api,
    id: "abel",
    family: "Abel",
    version: "Version 1.003",
    npmVersion: input.version,
    packages,
    subsets: ["extra", "latin"],
    variants: { "400": { normal: { latin: { url: { woff2 } } } } },
  });
  const pkg = { static: input.version };
  for (const invalid of [
    detail(url, undefined),
    detail(url, { variable: input.version }),
    detail(url, { static: "6.0.1" }),
    ...[
      url.replace("https:", "http:"),
      url.replace(".net/", ".net.example/"),
      url.replace("fontsource/", "fontsource-variable/"),
      url.replace("abel@", "other@"),
      url.replace("6.0.0", "6.0.1"),
      url.replace("6.0.0", "latest"),
      url.replace("latin", "extra"),
      url.replace("400", "700"),
      url.replace("normal", "italic"),
      url.replace("woff2", "woff"),
      url.replace("latin", "%6catin"),
      url + "?download",
      url + "#file",
    ].map((value) => detail(value, pkg)),
  ]) {
    const start = sent.length;
    replies.push(json(invalid));
    await expect(service.acquire(actor, input)).rejects.toMatchObject({
      code: "FONT_FETCH_UNSAFE",
    });
    expect(sent.slice(start)).toEqual(["/v1/fonts/abel"]);
  }
  expect(actor.inspect).not.toHaveBeenCalled();
  const name = "/files/abel-latin-400-normal.woff2";
  replies.push(json(detail(url, pkg)), json({ files: [{ ...file, name }] }), {
    body: data,
  });
  actor.inspect.mockResolvedValueOnce(
    Buffer.from(response.toString().replaceAll("Test", "Abel")),
  );
  await service.acquire(actor, input);
  expect(sent.slice(-2)).toEqual([
    "/v1/package/npm/@fontsource/abel@6.0.0/flat",
    "/npm/@fontsource/abel@6.0.0" + name,
  ]);
});

it("matches the exact Fontsource package file hash before isolated WOFF2 unpacking", async () => {
  const actor = owner();
  const store = authority();
  const service = externalFontFetch({ enabled, fontsource: store.db.raw });
  const { name, file, api, output, response } = fontsourceDownload();
  for (const change of [
    { npmVersion: "1.2.4" },
    { variants: {} },
    { styles: ["italic"] },
  ]) {
    replies.push(json({ ...api, ...change }));
    await expect(service.acquire(actor, fontsource)).rejects.toThrow();
  }
  for (const files of [
    [file, file],
    [{ ...file, name: "/other" }],
    [{ ...file, hash: "?" }],
  ]) {
    replies.push(json(api), json({ files }));
    await expect(service.acquire(actor, fontsource)).rejects.toThrow();
  }
  replies.push(json(api), json({ files: [file] }), {
    body: Buffer.from("forged"),
  });
  await expect(service.acquire(actor, fontsource)).rejects.toThrow();
  expect(actor.inspect).not.toHaveBeenCalled();
  replies.push(json(api), json({ files: [file] }), { body: data });
  actor.inspect.mockResolvedValueOnce(response);
  const result = await service.acquire(actor, fontsource);
  expect(result.files[0]?.bytes).toEqual(output);
  expect(result.files[0]?.inspection.unpack?.format).toBe("woff2");
  const stage = result.registration();
  expect(stage.readBlob(sha256Hex(output))).toEqual(output);
  defined(result.files[0]?.optionsBytes).fill(1);
  expect(stage.check).toThrow();
  expect(() => result.registration()).toThrow();
  expect(requests.slice(-3).map((r) => r.servername)).toEqual([
    "api.fontsource.org",
    "data.jsdelivr.com",
    "cdn.jsdelivr.net",
  ]);
  expect(sent.slice(-2)).toEqual([
    "/v1/package/npm/@fontsource/demo@1.2.3/flat",
    "/npm/@fontsource/demo@1.2.3" + name,
  ]);
  store.restart();
  const restarted = externalFontFetch({ enabled, fontsource: store.db.raw });
  const changed = {
    ...file,
    hash: createHash("sha256").update("forged").digest("base64"),
  };
  replies.push(json(api), json({ files: [changed] }));
  await expect(restarted.acquire(actor, fontsource)).rejects.toThrow();
  expect(sent.at(-1)).toMatch(/\/flat$/);
  expect(actor.inspect).toHaveBeenCalledOnce();
});

function archive(bytes: Buffer, member: string) {
  const name = Buffer.from(member);
  const head = Buffer.alloc(42);
  const report = frame(data);
  head.writeUInt16BE(name.length);
  head.writeUInt32BE(data.length, 2);
  head.writeUInt32BE(report.length, 6);
  head.write(sha256Hex(data), 10, "hex");
  return Buffer.concat([
    Buffer.from(sha256Hex(bytes), "hex"),
    Buffer.from([1]),
    head,
    name,
    data,
    report,
  ]);
}
it("requires the isolated archive digest, member, count and complete frame", () => {
  const plan = planFetchedFont({
    filename: "release.zip",
    original: identity(data),
  });
  const valid = archive(data, "fonts/Test.ttf");
  expect(plan.verify(data, valid).files[0]?.member).toBe("fonts/Test.ttf");
  const excess = Buffer.from(valid);
  excess[32] = 17;
  const damaged = Buffer.from(valid);
  damaged.fill(0, 43, 75);
  for (const invalid of [
    excess,
    damaged,
    archive(Buffer.from("other"), "Test.ttf"),
    valid.subarray(0, -1),
    archive(data, "../Test.ttf"),
  ])
    expect(() => plan.verify(data, invalid)).toThrow();
  const deb = planFetchedFont({
    filename: "package.deb",
    original: identity(data),
  });
  expect(() => deb.verify(data, valid)).toThrow();
});

function signedDebian(fixture: ReturnType<typeof debianFixture>, now: number) {
  const { metadata, policy } = fixture;
  const verify = vi.mocked(verifyCleartextSignature);
  const signed = (index = metadata().packages.bytes, date = fixture.date) => {
    const { release, signature } = metadata(index, date);
    verify.mockReturnValue({
      primaryFingerprint: policy.primaryFingerprint,
      signerFingerprint: policy.signerFingerprint,
      hashAlgorithm: "8",
      expiresAt: 0,
      signedAt: new Date(now - 1000).toISOString(),
      plaintext: release.bytes,
    });
    replies.push({
      body: Buffer.concat([
        Buffer.from("-----BEGIN PGP SIGNED MESSAGE-----\nHash: SHA256\n\n"),
        release.bytes,
        signature.bytes,
      ]),
    });
  };
  return { verify, signed };
}

const debianCdn = "https://cdn-fastly.deb.debian.org";
const inRelease = "/debian/dists/fixture/InRelease";
const debianTarget = debianCdn + inRelease;

function fetchInRelease() {
  return withFontFetch(
    new AbortController().signal,
    () => true,
    (session) => session.get("debian", inRelease, 1024, undefined, "debian"),
  );
}

it.each([
  inRelease,
  "//cdn-fastly.deb.debian.org" + inRelease,
  "http://cdn-fastly.deb.debian.org" + inRelease,
  "https://deb.debian.org" + inRelease,
  "https://other.cdn-fastly.deb.debian.org" + inRelease,
  debianCdn + ".example.org" + inRelease,
  debianCdn + ":444" + inRelease,
  debianCdn + ":443" + inRelease,
  "https://user:pass@cdn-fastly.deb.debian.org" + inRelease,
  "https://@cdn-fastly.deb.debian.org" + inRelease,
  debianCdn + "/other/.." + inRelease,
  debianTarget.replace("fixture", "stable"),
  debianTarget.replace("InRelease", "%49nRelease"),
  debianTarget + "?query",
  debianTarget + "#fragment",
])(
  "rejects an untrusted Debian Location before DNS (case %#)",
  async (target) => {
    replies.push(redirect(target));
    await expect(fetchInRelease()).rejects.toMatchObject({
      code: "FONT_FETCH_UNSAFE",
    });
    expect(lookup).toHaveBeenCalledTimes(1);
  },
);

it.each(["raw", "debian"] as const)(
  "does not grant ordinary %s requests access to the Debian mirror",
  async (host) => {
    replies.push(redirect(debianTarget));
    await expect(
      withFontFetch(
        new AbortController().signal,
        () => true,
        (session) => session.get(host, inRelease, 1024, undefined, true),
      ),
    ).rejects.toMatchObject({ code: "FONT_FETCH_UNSAFE" });
    expect(lookup).toHaveBeenCalledTimes(1);
  },
);

it.each([
  "duplicate",
  "oversize",
  "status",
  "second",
  "private",
  "peer",
  "tls",
  "deadline",
])("stops an unsafe Debian transfer (%s)", async (reason) => {
  const first = redirect(debianTarget);
  if (reason === "status") first.status = 307;
  if (reason === "duplicate") first.locations = [debianTarget, debianTarget];
  if (reason === "oversize")
    first.headers = { location: debianTarget, "content-length": "1025" };
  first.onRead = () => {
    if (reason === "private") network.address = "127.0.0.1";
    if (reason === "peer") network.peer = "104.18.32.48";
    if (reason === "tls") network.authorized = false;
    if (reason === "deadline") clock += 300000;
  };
  replies.push(
    first,
    reason === "second" ? redirect(debianTarget) : { body: data },
  );
  await expect(fetchInRelease()).rejects.toThrow();
  expect(sent).toHaveLength(reason === "second" ? 2 : 1);
  expect(lookup).toHaveBeenCalledTimes(
    ["duplicate", "oversize", "status", "deadline"].includes(reason) ? 1 : 2,
  );
});

it.each(["direct", "cdn", "signature", "index", "package"])(
  "verifies Debian downloads before inspection (%s)",
  async (mode) => {
    const now = Date.UTC(2026, 11, 29, 1);
    vi.spyOn(Date, "now").mockReturnValue(now);
    const member = "usr/share/fonts/Test.ttf";
    const fixture = debianFixture(now, "amd64", "all", member, data);
    const { verify, signed } = signedDebian(fixture, now);
    signed();
    const signedRelease = defined(replies.shift());
    const { file, policy } = fixture;
    const index = fixture.metadata().packages;
    const paths = [inRelease, "/debian/" + index.path, "/debian/" + file.path];
    for (const [i, body] of [
      signedRelease.body,
      index.bytes,
      file.bytes,
    ].entries()) {
      if (mode !== "direct") {
        const hop = redirect(debianCdn + defined(paths[i]));
        hop.onRead = () => {
          network.peer = network.address = "104.18.32.48";
        };
        replies.push(hop);
      }
      const corrupt =
        (mode === "index" && i === 1) || (mode === "package" && i === 2);
      replies.push({
        body: corrupt ? Buffer.alloc(body.length) : body,
        onRead: () => {
          network.peer = network.address = publicAddress;
        },
      });
    }
    if (mode === "signature")
      verify.mockImplementationOnce(() => {
        throw new Error("bad signature");
      });
    const actor = owner();
    actor.inspect.mockResolvedValueOnce(archive(file.bytes, member));
    const attempt = externalFontFetch({
      enabled,
      debian: policy,
      debianIndex: authority().db.raw,
    }).acquire(actor, debian);
    if (mode !== "direct" && mode !== "cdn") {
      await expect(attempt).rejects.toThrow();
      expect(sent).toHaveLength(
        mode === "signature" ? 2 : mode === "index" ? 4 : 6,
      );
      expect(actor.inspect).not.toHaveBeenCalled();
      return;
    }
    const result = await attempt;
    expect(result.files[0]?.member).toBe(member);
    expect(sent).toEqual(
      mode === "direct" ? paths : paths.flatMap((path) => [path, path]),
    );
    expect(lookup).toHaveBeenCalledTimes(sent.length);
    for (const [i, request] of requests.entries()) {
      const cdn = mode === "cdn" && i % 2 === 1;
      const host = cdn ? "cdn-fastly.deb.debian.org" : "deb.debian.org";
      expect(request).toMatchObject({
        hostname: cdn ? "104.18.32.48" : publicAddress,
        servername: host,
        port: 443,
        rejectUnauthorized: true,
      });
      expect(request.auth).toBeUndefined();
      expect(request.headers).toEqual({
        Host: host,
        Accept: "application/octet-stream",
        "User-Agent": "latex-renderer",
        "Accept-Encoding": "identity",
        Connection: "close",
      });
    }
  },
);

it.each(["complete", "cancel", "advance", "policy"])(
  "retains the Debian floor across shared intake and a policy reload (%s)",
  async (outcome) => {
    const f = await transferFixture("admin");
    includeDebianInAdapterTest();
    const now = Math.floor(Date.now() / 1000) * 1000;
    const member = "usr/share/fonts/Test.ttf";
    const fixture = debianFixture(now, "amd64", "all", member, data);
    const { metadata, file, policy, date } = fixture;
    f.deps.fontFamilyIntake = { debian: policy };
    f.policy();
    const { signed } = signedDebian(fixture, now);
    const start = async () => {
      const reply = await f.request("POST", "transfers", {
        scope: "shared",
        request: debian,
      });
      expect(reply.status).toBe(202);
      return ((await reply.json()) as { transferId: string }).transferId;
    };
    signed();
    replies.push({ body: metadata().packages.bytes }, { body: file.bytes });
    f.fetched.mockResolvedValueOnce(archive(file.bytes, member));
    const id = await start();
    await f.processNext();
    await f.status(id, "confirm");
    const history = () =>
      f.db.raw
        .prepare(
          "SELECT codename,release_date,release_sha256 FROM font_debian_releases",
        )
        .all();
    const accepted = {
      codename: policy.codename,
      release_date: date,
      release_sha256: sha256Hex(metadata().release.bytes),
    };
    expect(history()).toEqual([accepted]);
    const path = "transfers/" + id;
    if (outcome === "cancel") {
      await f.request("DELETE", path);
      await f.status(id, "cancelled");
      expect(f.load).not.toHaveBeenCalled();
    } else {
      f.hook.mockImplementation(() => {
        if (outcome === "advance")
          f.db.raw
            .prepare(
              "UPDATE font_debian_releases SET release_date=release_date+1000,release_sha256=?",
            )
            .run("b".repeat(64));
        if (outcome === "policy") policy.minimumReleaseDate = date + 1000;
      });
      expect(
        (await f.request("POST", path + "/selection", { confirm: true }))
          .status,
      ).toBe(202);
      await f.processNext();
      await f.status(id, outcome === "complete" ? "added" : "failed");
      expect(f.hook).toHaveBeenCalledOnce();
    }
    expect(f.db.fonts.list("owner")).toHaveLength(
      outcome === "complete" ? 1 : 0,
    );
    expect(f.db.fonts.pendingBytes()).toBe(0);
    expect(savedLookups(f.db)).toEqual(outcome === "complete" ? [debian] : []);
    if (outcome !== "advance") expect(history()).toEqual([accepted]);
    if (outcome !== "policy") f.policy(2);
    signed(undefined, outcome === "policy" ? date : date - 1000);
    const count = sent.length;
    await f.status(await start(), "failed");
    expect(sent).toHaveLength(count + 1);
    expect(sent.at(-1)).toMatch(/InRelease$/);
    expect(f.fetched).toHaveBeenCalledOnce();
  },
  15000,
);

it("binds the Debian signer, full index and exact package before isolated inspection", async () => {
  const now = Date.UTC(2026, 11, 29, 1);
  vi.spyOn(Date, "now").mockReturnValue(now);
  const fixture = debianFixture(
    now,
    "amd64",
    "all",
    "usr/share/fonts/Test.ttf",
    data,
  );
  const { policy, metadata, file } = fixture;
  const state = authority();
  await expect(
    externalFontFetch({ enabled, debian: policy }).acquire(owner(), debian),
  ).rejects.toMatchObject({ code: "FONT_FETCH_DENIED" });
  expect(sent).toHaveLength(0);
  const service = externalFontFetch({
    enabled,
    debian: policy,
    debianIndex: state.db.raw,
  });
  const actor = owner();
  const { verify, signed } = signedDebian(fixture, now);
  signed();
  verify.mockImplementationOnce(() => {
    throw new Error("bad signature");
  });
  await expect(
    service.currentFamily(actor, debian, ["Test"]),
  ).rejects.toThrow();
  expect(sent).toHaveLength(1);
  signed();
  verify.mockImplementationOnce(() => {
    throw new Error("bad signature");
  });
  await expect(service.acquire(actor, debian)).rejects.toThrow();
  expect(sent).toHaveLength(2);
  signed();
  const changed = Buffer.from(metadata().packages.bytes);
  changed[changed.length - 4] = 99;
  replies.push({ body: changed });
  await expect(service.acquire(actor, debian)).rejects.toThrow();
  const duplicate = Buffer.from(fixture.stanza.repeat(2));
  signed(duplicate);
  replies.push({ body: duplicate });
  await expect(service.acquire(actor, debian)).rejects.toThrow();
  expect(actor.inspect).not.toHaveBeenCalled();
  signed();
  replies.push({ body: metadata().packages.bytes }, { body: file.bytes });
  actor.inspect.mockResolvedValueOnce(
    archive(file.bytes, "usr/share/fonts/Test.ttf"),
  );
  const result = await service.acquire(actor, debian);
  expect(sent.at(-1)).toBe("/debian/" + file.path);
  expect(result.files[0]?.member).toBe("usr/share/fonts/Test.ttf");
  const { pin, evidence } = result;
  const inspected = sha256Hex("inspection");
  const observe = () => fontObservations(state.db, () => {});
  expect(observe()(pin, evidence, inspected)).toBe(true);
  const selected = result.selectFamily();
  expect(selected.family).toMatchObject({ name: "Test", count: 1 });
  const stage = result.registration();
  expect(selected.inputs).toEqual(stage.inputs);
  const input = defined(stage.inputs[0]);
  expect(input.source.itemId).not.toBe(result.pin.itemId);
  expect(input.source.artifact).toEqual(identity(file.bytes));
  expect(input.inspection.original).toEqual(identity(data));
  defined(result.files[0]).member = "usr/share/fonts/Other.ttf";
  expect(stage.check).toThrow();
  expect(() => result.registration()).toThrow();
  signed(metadata().packages.bytes, fixture.date - 1000);
  await expect(service.acquire(actor, debian)).rejects.toThrow();
  expect(replies).toHaveLength(0);

  state.restart();
  expect(observe()(pin, evidence, sha256Hex("different"))).toBe(false);
  expect(observe()(pin, evidence, inspected)).toBe(true);
  const restarted = externalFontFetch({
    enabled,
    debian: { ...policy, minimumReleaseDate: policy.minimumReleaseDate - 1000 },
    debianIndex: state.db.raw,
  });
  for (const [bytes, date] of [
    [metadata().packages.bytes, fixture.date - 1000],
    [changed, fixture.date],
  ] as const) {
    signed(bytes, date);
    const count = sent.length;
    await expect(restarted.acquire(actor, debian)).rejects.toThrow();
    expect(sent).toHaveLength(count + 1);
    expect(sent.at(-1)).toMatch(/InRelease$/);
  }
  expect(actor.inspect).toHaveBeenCalledOnce();
  const modern = { ...debian, packageName: "fonts-lmodern" };
  const path = "pool/main/l/lmodern/fonts-lmodern_1_all.deb";
  const stanza = fixture.stanza
    .replace("Package: fonts-axis", "Package: fonts-lmodern\nSource: lmodern")
    .replace(file.path, path);
  for (const candidate of [
    stanza.replace("/l/lmodern/", "/f/fonts-lmodern/"),
    stanza.replace("/l/", "/l/../"),
    stanza,
  ]) {
    const packages = Buffer.from(candidate);
    signed(packages);
    replies.push({ body: packages });
    const separate = externalFontFetch({
      enabled,
      debian: policy,
      debianIndex: authority().db.raw,
    });
    if (candidate !== stanza) {
      await expect(separate.acquire(actor, modern)).rejects.toMatchObject({
        code: "FONT_FETCH_UNSAFE",
      });
      expect(actor.inspect).toHaveBeenCalledOnce();
      continue;
    }
    replies.push({ body: file.bytes });
    actor.inspect.mockResolvedValueOnce(
      archive(file.bytes, "usr/share/fonts/Test.ttf"),
    );
    await separate.acquire(actor, modern);
    expect(sent.at(-1)).toBe("/debian/" + path);
    expect(actor.inspect).toHaveBeenCalledTimes(2);
  }

  clock += 120000;
  const read = async (resolver: typeof restarted, issued: number) => {
    signed(metadata().packages.bytes, issued);
    replies.push({ body: metadata().packages.bytes }, { body: file.bytes });
    actor.inspect.mockResolvedValueOnce(
      archive(file.bytes, "usr/share/fonts/Test.ttf"),
    );
    return (await resolver.acquire(actor, debian)).registration();
  };
  const earlier = await read(restarted, fixture.date);
  expect(earlier.check).not.toThrow();
  const other = state.open();
  try {
    const later = await read(
      externalFontFetch({ enabled, debian: policy, debianIndex: other.raw }),
      fixture.date + 1000,
    );
    expect(later.check).not.toThrow();
    expect(earlier.check).toThrow();
  } finally {
    other.close();
  }
});

function git(kind: string, content: Buffer) {
  return createHash("sha1")
    .update(kind + " " + String(content.length) + "\0")
    .update(content)
    .digest("hex");
}
function tree(entries: [string, Buffer | string][]) {
  const tree = entries.map(([path, content]) =>
    typeof content === "string"
      ? { path, type: "tree", mode: "040000", sha: content }
      : {
          path,
          type: "blob",
          mode: "100644",
          sha: git("blob", content),
          size: content.length,
        },
  );
  const body = Buffer.concat(
    tree.flatMap((e) => [
      Buffer.from(
        (e.type === "tree" ? "40000" : "100644") + " " + e.path + "\0",
      ),
      Buffer.from(e.sha, "hex"),
    ]),
  );
  return { tree, sha: git("tree", body), truncated: false };
}
function google(italic?: Buffer) {
  const name = "Test[wght].ttf";
  const metadata = Buffer.from(
    'name: "Test"\nfonts {\n  name: "Test"\n  style: "normal"\n  weight: 400\n  post_script_name: "Test-Regular"\n  filename: "Test[wght].ttf"\n}\n',
  );
  const files: [string, Buffer][] = [[name, data]];
  const second = "Test-Italic.ttf";
  if (italic) files.push([second, italic]);
  const description = italic
    ? Buffer.concat([
        metadata,
        Buffer.from(
          'fonts {\n  name: "Test"\n  style: "italic"\n  weight: 700\n  post_script_name: "Test-BoldItalic"\n  filename: "Test-Italic.ttf"\n}\n',
        ),
      ])
    : metadata;
  const family = tree([["METADATA.pb", description], ...files]);
  const ofl = tree([["test", family.sha]]);
  const apache = tree([["alpha", "a".repeat(40)]]);
  const ufl = tree([["ubuntu", "b".repeat(40)]]);
  const root = tree([
    ["apache", apache.sha],
    ["ofl", ofl.sha],
    ["ufl", ufl.sha],
  ]);
  const version = "c".repeat(40);
  const familyMetadataList = [
    { family: "Test" },
    { family: "Ubuntu", fonts: { "400": {}, "400i": {} }, license: "UFL" },
    ...Array.from({ length: 70 }, (_, i) => ({
      family: "Other Family " + String(i),
    })),
  ];
  replies.push(
    json({ familyMetadataList }),
    json({ sha: version, commit: { tree: { sha: root.sha } } }),
    json(root),
    json(apache),
    json(ofl),
    json(ufl),
  );
  return { family, metadata: description, version, root };
}

it("resolves a scheduled Google family from the checked catalogue", async () => {
  const actor = owner();
  const { family, metadata, version } = google();
  replies.push(json(family), { body: metadata }, { body: data });
  const selected = await externalFontFetch({ enabled }).currentFamily(
    actor,
    { source: "google-fonts", family: "Test" },
    ["Test"],
  );
  expect(selected.pin.version).toBe(version);
  expect(selected.names).toEqual(["Test"]);
  selected.check();
});

it("searches every page locally, pins a variable filename and invalidates handles on refresh", async () => {
  const service = externalFontFetch({ enabled: ["google-fonts"] });
  const actor = owner();
  const { family, metadata, version } = google();
  const catalogue = defined(replies[0]);
  catalogue.body = Buffer.concat([Buffer.from(")]}',\n"), catalogue.body]);
  await service.refreshGoogle(actor);
  expect(service.searchGoogle(actor, "otherfamily", 64).entries).toHaveLength(
    6,
  );
  expect(service.searchGoogle(actor, "").total).toBe(72);
  const match = defined(service.searchGoogle(actor, "TeSt").entries[0]);
  expect(sent).toHaveLength(6);
  expect(sent[0]).toBe("/metadata/fonts");
  replies.push(json(family), { body: metadata });
  const styles = await service.googleStyles(actor, match.id);
  const id = defined(styles.entries[0]).id;
  await expect(
    styles.acquire(actor, "https://example.com/font.ttf"),
  ).rejects.toThrow();
  replies.push({ body: Buffer.from("forged") });
  await expect(styles.acquire(actor, id)).rejects.toThrow();
  expect(actor.inspect).not.toHaveBeenCalled();
  replies.push({ body: data });
  actor.inspect.mockResolvedValueOnce(
    Buffer.from(frame(data).toString().replace("Test-Regular", "Test-Bold")),
  );
  await expect(styles.acquire(actor, id)).rejects.toThrow();
  replies.push({ body: data });
  const result = await styles.acquire(actor, id);
  expect(result.pin.version).toBe(version);
  expect(result.registration().inputs[0]?.source).toEqual(result.pin);
  expect(requests.at(-1)?.servername).toBe("raw.githubusercontent.com");
  expect(sent.at(-1)).toBe(
    "/google/fonts/" + version + "/ofl/test/Test%5Bwght%5D.ttf",
  );
  clock += 23 * 3600000;
  google();
  await service.refreshGoogle(actor);
  expect(() => result.registration()).toThrow();
  await expect(styles.acquire(actor, id)).rejects.toThrow();
  actor.current.mockReturnValue(false);
  expect(() => service.searchGoogle(actor, "Test")).toThrow();
});
it.each(["truncated", "changed"])(
  "never publishes a %s directory tree",
  async (condition) => {
    const { root } = google();
    replies[2] = json(
      condition === "truncated"
        ? { ...root, truncated: true }
        : { ...root, tree: root.tree.slice(1) },
    );
    const service = externalFontFetch({ enabled });
    await expect(service.refreshGoogle(owner())).rejects.toThrow();
    expect(() => service.searchGoogle(owner(), "")).toThrow();
  },
);
it("keeps the prior complete index through a failed refresh only until its deadline", async () => {
  const service = externalFontFetch({ enabled });
  google();
  await service.refreshGoogle(owner());
  clock += 23 * 3600000;
  replies.push(json({ familyMetadataList: [] }));
  await expect(service.refreshGoogle(owner())).rejects.toThrow();
  expect(service.searchGoogle(owner(), "Ubuntu")).toMatchObject({
    total: 1,
    entries: [{ variantCount: 2, license: "UFL" }],
  });
  clock += 3600000;
  expect(() => service.searchGoogle(owner(), "Test")).toThrow();
});

it("aborts without waiting for a lost inspection reply", async () => {
  const actor = owner();
  const controller = new AbortController();
  release();
  actor.inspect.mockImplementationOnce(() => {
    queueMicrotask(() => controller.abort());
    return new Promise<Buffer>(() => {});
  });
  await expect(
    externalFontFetch({ enabled }).acquire(
      { ...actor, signal: controller.signal },
      github,
    ),
  ).rejects.toThrow();
  expect(actor.inspect).toHaveBeenCalledOnce();
});

it("uses every Google entry from one immutable index, including italic, and rejects a missing style", async () => {
  const service = externalFontFetch({ enabled });
  const actor = owner();
  const italic = Buffer.from("italic bytes");
  const { family, metadata } = google(italic);
  await service.refreshGoogle(actor);
  const match = defined(service.searchGoogle(actor, "Test").entries[0]);
  replies.push(json(family), { body: metadata });
  const styles = await service.googleStyles(actor, match.id);
  styles.entries.pop();
  replies.push({ body: data }, { body: Buffer.from("wrong") });
  await expect(styles.acquireFamily(actor)).rejects.toThrow();
  const report = Buffer.from(
    frame(italic)
      .toString()
      .replace("Test-Regular", "Test-BoldItalic")
      .replace("Regular", "Bold Italic")
      .replace("upright", "italic")
      .replace('"weight":400', '"weight":700'),
  );
  actor.inspect
    .mockResolvedValueOnce(frame(data))
    .mockResolvedValueOnce(report);
  replies.push({ body: data }, { body: italic });
  const all = await styles.acquireFamily(actor);
  expect(all.family).toMatchObject({
    name: "Test",
    count: 2,
    variants: [
      { weight: 400, slant: "upright" },
      { weight: 700, slant: "italic" },
    ],
  });
  expect(all.inputs).toHaveLength(2);
  expect(all.readBlob(sha256Hex(italic))).toEqual(italic);
  all.inputs.pop();
  expect(all.check).toThrow();
});

it("checks excluded files too and only hands the chosen family to storage", async () => {
  const service = externalFontFetch({ enabled });
  const actor = owner();
  const bytes = Buffer.from("two families");
  const second = Buffer.from("other");
  const member = (name: string, content: Buffer, report: Buffer) => {
    const header = Buffer.alloc(42);
    header.writeUInt16BE(name.length);
    header.writeUInt32BE(content.length, 2);
    header.writeUInt32BE(report.length, 6);
    header.write(sha256Hex(content), 10, "hex");
    return Buffer.concat([header, Buffer.from(name), content, report]);
  };
  const response = (report: Buffer) =>
    Buffer.concat([
      Buffer.from(sha256Hex(bytes), "hex"),
      Buffer.from([2]),
      member("Test.ttf", data, frame(data)),
      member("Other.ttf", second, report),
    ]);
  release(bytes, {}, "Demo.zip");
  actor.inspect.mockResolvedValueOnce(response(frame(data)));
  await expect(service.acquire(actor, github)).rejects.toThrow();
  release(bytes, {}, "Demo.zip");
  actor.inspect.mockResolvedValueOnce(
    response(Buffer.from(frame(second).toString().replaceAll("Test", "Other"))),
  );
  const result = await service.acquire(actor, github);
  expect(result.families.map((item) => item.name)).toEqual(["Test", "Other"]);
  expect(() => result.selectFamily()).toThrow();
  expect(() => result.selectFamily("unknown")).toThrow();
  expect(() => result.registration()).toThrow();
  expect(() => result.registration(["Test", "Other"])).toThrow();
  const selected = result.selectFamily("Test");
  expect(selected.inputs).toHaveLength(1);
  expect(selected.readBlob(sha256Hex(data))).toEqual(data);
  expect(() => selected.readBlob(sha256Hex(second))).toThrow();
  const { db, path } = authority();
  const store = new RendererFontStore(db, dirname(path), 2 ** 24, 0);
  await store.applyFamily(
    "owner",
    selected,
    null,
    fontUpdateWorker(),
    actor.signal,
    () => {},
  );
  expect(store.list("owner").map((font) => font.filename)).toEqual([
    "Test.ttf",
  ]);
  defined(result.files[1]).originalBytes.fill(0);
  expect(selected.check).toThrow();
});

const fontsourceCases = [
  { id: "demo", subset: "latin", variableOnly: false, legacy: true },
  { id: "demo", subset: "latin", variableOnly: false, legacy: false },
  {
    id: "chiron-hei-hk",
    subset: "chinese-traditional",
    variableOnly: true,
    legacy: false,
  },
  {
    id: "chiron-sung-hk",
    subset: "chinese-hongkong",
    variableOnly: true,
    legacy: false,
  },
].flatMap((row) =>
  (!row.legacy ? ["direct", "search"] : ["direct"]).map((mode) => ({
    ...row,
    mode,
  })),
);

it.each(
  fontsourceCases.flatMap((row) =>
    [true, false].map((scheduled) => ({ ...row, scheduled })),
  ),
)(
  "uses a single Fontsource manifest for $id (legacy $legacy, $mode, scheduled $scheduled) and rejects omissions and a mismatched last file",
  async ({ id, subset, variableOnly, legacy, mode, scheduled }) => {
    const version = variableOnly ? "6.0.1" : "1.2.3";
    const actor = owner();
    const store = authority();
    const service = externalFontFetch({ enabled, fontsource: store.db.raw });
    const input = {
      source: "fontsource",
      id,
      version,
      subset,
      format: "woff2",
    } as const;
    const styles = ["normal", "italic"];
    const entries = styles.map((style) => {
      const name =
        "/files/" +
        id +
        "-" +
        subset +
        (variableOnly ? "-wght-" : "-400-") +
        style +
        ".woff2";
      const bytes = Buffer.from("encoded " + style);
      const output = Buffer.from("sfnt " + style);
      const header = [
        "1",
        "woff2",
        bytes.length,
        sha256Hex(bytes),
        process.versions.node,
        process.versions.brotli,
        "ttf",
        "1:" + sha256Hex("glyph"),
      ].join(" ");
      const base = variableOnly
        ? Buffer.from(
            frame(output)
              .toString()
              .replace(
                '"variable":false',
                '"variable":true,"axes":[{"tag":"wght","min":200,"default":400,"max":900}]',
              ),
          )
        : frame(output);
      const report =
        style === "normal"
          ? base
          : Buffer.from(
              base
                .toString()
                .replaceAll("Regular", "Italic")
                .replace("upright", "italic"),
            );
      return {
        style,
        bytes,
        report,
        output,
        response: Buffer.concat([
          Buffer.from(header + "\n"),
          report,
          Buffer.from("\n"),
          output,
        ]),
        file: {
          name,
          size: bytes.length,
          hash: createHash("sha256").update(bytes).digest("base64"),
        },
        latin: {
          url: {
            woff2: legacy
              ? "https://cdn.jsdelivr.net/npm/@fontsource/demo@1.2.3" + name
              : `https://cdn.jsdelivr.net/fontsource/fonts/${id}@${version}/${subset}-400-${style}.woff2`,
          },
        },
      };
    });
    const variants = Object.fromEntries(
      entries.map(({ style, latin }) => [style, { latin }]),
    );
    const api = {
      id,
      family: "Test",
      version: "1",
      npmVersion: version,
      weights: variableOnly ? [200, 300, 400, 500, 600, 700, 800, 900] : [400],
      styles,
      subsets: [subset],
      variable: !legacy,
      ...(legacy
        ? {}
        : {
            packages: variableOnly
              ? { variable: version }
              : { static: version, variable: version },
          }),
      variants: variableOnly ? {} : { "400": variants },
    };
    const files = entries.map((e) => e.file);
    const first = defined(entries[0]);
    if (variableOnly) {
      for (const packages of [
        { variable: "6.0.0" },
        { static: version, variable: version },
      ]) {
        replies.push(json({ ...api, packages }));
        await expect(service.fontsourceFamily(actor, input)).rejects.toThrow();
        expect(sent.at(-1)).toBe("/v1/fonts/" + id);
      }
      replies.push(json(api), json({ files }), { body: first.bytes });
      actor.inspect.mockResolvedValueOnce(
        Buffer.from(
          first.response.toString().replace('"max":900', '"max":800'),
        ),
      );
      await expect(
        service.fontsourceFamily(actor, input),
      ).rejects.toMatchObject({ code: "FONT_FETCH_UNSAFE" });
      expect(
        store.db.raw.prepare("SELECT path FROM fontsource_pins").all(),
      ).toEqual([]);
    }
    const slices = variableOnly
      ? files.map((file) => ({
          ...file,
          name: file.name.replace(".woff2", "-1.woff2"),
        }))
      : [];
    for (const fault of ["missing", "mismatch", "complete"]) {
      replies.push(
        json(api),
        json({
          files: [...slices, ...(fault === "missing" ? [first.file] : files)],
        }),
        { body: first.bytes },
      );
      actor.inspect.mockResolvedValueOnce(first.response);
      if (fault === "mismatch") replies.push({ body: Buffer.from("changed") });
      if (fault === "complete") {
        const last = defined(entries[1]);
        replies.push({ body: last.bytes });
        actor.inspect.mockResolvedValueOnce(last.response);
        const result = scheduled
          ? await service.currentFamily(
              actor,
              { source: "fontsource", id, subset, format: input.format },
              ["Test"],
            )
          : await service.fontsourceFamily(actor, input);
        if (variableOnly) {
          expect(defined(result.family).count).toBe(16);
          expect(defined(result.family).variants).toContainEqual(
            expect.objectContaining({ weight: 900, slant: "italic" }),
          );
          expect(sent.slice(-2)).toEqual(
            files.map(
              ({ name }) =>
                "/npm/@fontsource-variable/" + id + "@" + version + name,
            ),
          );
          expect(sent.some((path) => path.endsWith("-1.woff2"))).toBe(false);
          expect(result.check).not.toThrow();
          const fonts = new RendererFontStore(
            store.db,
            dirname(store.path),
            2 ** 24,
            0,
            { type: "user", id: "owner", appRead: true },
          );
          const installed = await fonts.applyFamily(
            "owner",
            result,
            null,
            fontUpdateWorker(),
            actor.signal,
            () => {},
          );
          expect(fonts.familyPage("owner", "private").items).toMatchObject([
            { fileCount: 2, faceCount: 2, count: 16 },
          ]);
          expect(fonts.inspect("owner", installed.id)).toMatchObject({
            shareTerms: [{ share: "unknown" }, { share: "unknown" }],
          });
        } else
          expect(result.family).toMatchObject({
            name: "Test",
            count: 2,
            variants: [{ slant: "upright" }, { slant: "italic" }],
          });
        expect(result.inputs).toHaveLength(2);
      } else
        await expect(service.fontsourceFamily(actor, input)).rejects.toThrow();
    }
    expect(sent.filter((path) => path.endsWith("/flat"))).toHaveLength(
      variableOnly ? 4 : 3,
    );
    if (!variableOnly && mode !== "search") return;
    const f = await transferFixture("admin");
    f.policy();
    if (mode === "search")
      replies.push(json([{ id, family: "Test", subsets: [subset] }]));
    replies.push(json(api), json({ files: [...slices, ...files] }));
    for (const entry of entries) {
      replies.push({ body: entry.bytes });
      f.fetched.mockResolvedValueOnce(entry.response);
    }
    f.load.mockImplementationOnce(
      async (_config, inputs, _signal, _journal, challenge) => {
        await challenge(Buffer.from("cache"));
        return inputs.map(({ filename, bytes }) =>
          verifyFontInspection(
            filename,
            bytes,
            defined(entries.find((e) => bytes.equals(e.output))).report,
          ),
        );
      },
    );
    const { transferId } = (await (
      await f.request("POST", "transfers", {
        scope: "shared",
        request:
          mode === "search" ? { source: "fontsource", query: "esT" } : input,
      })
    ).json()) as { transferId: string };
    if (mode === "search") {
      expect(await f.status(transferId, "choose")).toMatchObject({
        total: 1,
        candidates: [{ name: "Test", subsets: [subset] }],
      });
      const select = (body: object) =>
        f.request("POST", "transfers/" + transferId + "/selection", body);
      expect((await select({ index: 0 })).status).toBe(409);
      expect((await select({ index: 0, subset: "fake" })).status).toBe(409);
      expect((await select({ index: 0, subset })).status).toBe(202);
    }
    await f.processNext();
    await f.processNext();
    expect(await f.status(transferId, "confirm")).toMatchObject({
      sharing: { shareTerms: [{ share: "unknown" }, { share: "unknown" }] },
    });
    await f.request("POST", "transfers/" + transferId + "/selection", {
      confirm: true,
    });
    await f.processNext();
    await f.status(transferId, "added");
    const page = async (): Promise<unknown> =>
      (await f.request("GET", "families?scope=shared")).json();
    expect(await page()).toMatchObject({
      items: [
        {
          fileCount: 2,
          faceCount: 2,
          count: variableOnly ? 16 : 2,
          automaticActive: false,
        },
      ],
    });
    expect(savedLookups(f.db)).toEqual([
      { source: "fontsource", id, subset, format: "woff2" },
    ]);
    f.saveWeekly("shared");
    const observe = vi.fn(() => true);
    f.deps.fontUpdateActivity = observe;
    f.db.raw.exec(
      "UPDATE fontsource_continuity SET paused=1, generation=lower(hex(randomblob(32)))",
    );
    expect(await page()).toMatchObject({ items: [{ automaticActive: false }] });
    expect(observe).not.toHaveBeenCalled();
  },
  15000,
);

for (const route of remoteFontRoutes) {
  it(
    "recovers the private family after a lost Remote " +
      route +
      " reply and renders with its ID",
    async () => {
      const f = await remoteFontFixture(route);
      githubList();
      release();
      const { confirm, previous } = await f.prepare();
      const result = { ...confirm, action: "result" };
      const other = f.connect();
      expect(await f.run(confirm, other)).toEqual({ status: "stopped" });
      if (route === "direct") {
        const forwarded = await f.relay(confirm);
        expect(await forwarded.json()).toMatchObject({
          result: { value: { status: "stopped" } },
        });
      }
      expect(await f.run({ ...confirm, digest: previous })).toEqual({
        status: "stopped",
      });
      expect(f.idleUntil()).toBeGreaterThan(Date.now());
      expect(f.load).not.toHaveBeenCalled();
      let protectedCommit = false;
      if (route === "agent") {
        const read = f.grants.lookup.bind(f.grants);
        vi.spyOn(f.grants, "lookup").mockImplementation((id, now) => {
          if (
            !protectedCommit &&
            f.db.raw.isTransaction &&
            f.db.raw.prepare("SELECT 1 FROM font_family_lookups").get()
          ) {
            expect(() => f.other.exec("BEGIN IMMEDIATE")).toThrow(
              /locked|busy/,
            );
            protectedCommit = true;
          }
          return read(id, now);
        });
      }
      // Retry with a fresh HTTP request (and relay RPC) while the original
      // confirmation is still waiting for the Worker.
      let duplicate: unknown;
      const load = defined(f.load.getMockImplementation());
      f.load.mockImplementationOnce(async (...args) => {
        duplicate = await f.run(confirm);
        f.wire.lose = true;
        return load(...args);
      });
      const lost = expect(f.run(confirm)).rejects.toThrow("Reply lost");
      await f.processNext();
      await lost;
      expect(duplicate).toEqual({ status: "unknown" });
      if (route === "agent") {
        expect(protectedCommit).toBe(true);
        f.other.exec("BEGIN IMMEDIATE; ROLLBACK");
      }
      f.restart();
      const receipt = await f.run(result);
      if (receipt.status !== "committed") throw new Error(receipt.status);
      expect(receipt.fontIds).toHaveLength(1);
      expect(f.wire.lost).toHaveProperty(
        route === "direct" ? "result.structuredContent.result" : "result.value",
        receipt,
      );
      expect(await f.run(confirm)).toEqual(receipt);
      expect(await f.run(result, other)).toEqual({ status: "unknown" });
      expect(await f.run({ ...result, digest: previous })).toEqual({
        status: "unknown",
      });
      expect(f.db.fonts.list("alice")).toMatchObject([
        { id: receipt.fontIds[0], scope: "private" },
      ]);
      expect(f.db.fonts.list("owner")).toEqual([]);
      expect(f.load).toHaveBeenCalledOnce();
      expect(f.fetched).toHaveBeenCalledOnce();
      expect(savedLookups(f.db)).toEqual([
        { source: github.source, repositoryId: 45 },
      ]);
      const job = await f.call(
        {
          inlineSource: String.raw`\documentclass{article}
\usepackage{fontspec}
\setmainfont{Test}
\begin{document}Test\end{document}`,
          engine: "lualatex",
          fontIds: receipt.fontIds,
        },
        f.connection,
        "create_render",
      );
      expect(job).toMatchObject({ job: { fontIds: receipt.fontIds } });
      expect(f.db.raw.prepare("SELECT font_id FROM job_fonts").all()).toEqual([
        { font_id: receipt.fontIds[0] },
      ]);
      f.policy(2, false);
      expect(await f.run(result)).toEqual({ status: "unknown" });
      f.policy(3);
      f.removeScope();
      if (route === "direct")
        expect(await f.direct(result)).toMatchObject({ isError: true });
      else expect((await f.relay(result)).status).toBe(403);
    },
  );

  it.each([
    "cancel",
    "cancel-loading",
    "revoke",
    "scope",
    "owner",
    "policy",
    "abort",
    "expiry",
  ] as const)(
    "blocks Remote " + route + " registration on %s",
    async (fault) => {
      const f = await remoteFontFixture(route);
      githubList();
      release();
      const { confirm } = await f.prepare();
      if (fault === "cancel") {
        expect(await f.run({ ...confirm, action: "cancel" })).toEqual({
          status: "cancellation_requested",
        });
        expect(await f.run(confirm)).toEqual({ status: "unknown" });
        expect(f.load).not.toHaveBeenCalled();
      } else {
        let cancelled = false;
        if (fault === "cancel-loading") {
          const load = defined(f.load.getMockImplementation());
          f.load.mockImplementationOnce(async (...args) => {
            const report = await load(...args);
            const reply = await f.run({ ...confirm, action: "cancel" });
            cancelled = reply.status === "cancellation_requested";
            return report;
          });
        }
        f.hook.mockImplementationOnce(() => {
          if (fault === "revoke") f.revoke();
          if (fault === "scope") f.removeScope();
          if (fault === "owner")
            f.db.raw.exec(
              "UPDATE users SET security_version=security_version+1 WHERE id='alice'",
            );
          if (fault === "policy") f.policy(2, false);
          if (fault === "abort") f.abort.abort();
          if (fault === "expiry")
            vi.spyOn(Date, "now").mockReturnValue(
              Date.now() + (route === "direct" ? 601000 : 31000),
            );
        });
        const pending = f.run(confirm).catch((error: unknown) => {
          if (!f.abort.signal.aborted) throw error;
          return { status: "disconnected" };
        });
        await f.processNext();
        expect((await pending).status).not.toBe("committed");
        expect(f.hook).toHaveBeenCalledOnce();
        if (fault === "cancel-loading") expect(cancelled).toBe(true);
      }
      expect(f.db.fonts.list("alice")).toEqual([]);
      expect(f.db.fonts.list("owner")).toEqual([]);
      expect(savedLookups(f.db)).toEqual([]);
      expect(f.db.fonts.pendingBytes()).toBe(0);
    },
  );
}

function collectionReport(bytes: Buffer) {
  const faces = inspectStructure("ttc", bytes);
  const receipt = [
    "1",
    "otc",
    bytes.length,
    sha256Hex(bytes),
    process.versions.node,
    "-",
    "ttc",
    ...faces.map(() => "7:" + "c".repeat(64)),
  ].join(" ");
  return Buffer.from(
    receipt + "\n" + inspectionFrame("ttc", identity(bytes), faces) + "\n",
  );
}

it.each(["direct", "archive"])(
  "stores a %s OTC with its original name and checked bytes, including after restart",
  async (kind) => {
    const pair = readFileSync("tests/fixtures/managed-fonts/Pair.otc");
    const zip = kind === "archive";
    const artifact = zip ? Buffer.from("sealed archive") : pair;
    release(artifact, {}, zip ? "Example.zip" : "Pair.OTC");
    const actor = owner();
    const report = collectionReport(pair);
    const name = Buffer.from("fonts/Pair.OTC");
    const header = Buffer.alloc(42);
    header.writeUInt16BE(name.length);
    header.writeUInt32BE(pair.length, 2);
    header.writeUInt32BE(report.length, 6);
    header.write(sha256Hex(pair), 10, "hex");
    actor.inspect.mockResolvedValueOnce(
      zip
        ? Buffer.concat([
            Buffer.from(sha256Hex(artifact), "hex"),
            Buffer.from([1]),
            header,
            name,
            pair,
            report,
          ])
        : report,
    );
    const transfer = await externalFontFetch({ enabled }).acquire(
      actor,
      github,
    );
    const selected = transfer.selectGroup();
    expect(selected.names).toEqual(["ProofOTCFirst", "ProofOTCSecond"]);
    expect(selected.readBlob(sha256Hex(pair))).toEqual(pair);
    expect(selected.inputs[0]?.inspection).toMatchObject({
      originalFilename: "Pair.OTC",
      filename: "Pair.ttc",
      unpack: null,
    });
    const state = authority();
    const store = new RendererFontStore(
      state.db,
      dirname(state.path),
      2 ** 24,
      0,
    );
    const { id } = await store.applyFamily(
      "owner",
      selected,
      null,
      fontUpdateWorker(),
      actor.signal,
      () => {},
    );
    state.restart();
    expect(state.db.fonts.inspect("owner", id).filename).toBe("Pair.ttc");
    expect(state.db.fonts.rights("owner", id).record).toMatchObject({
      originalFilename: "Pair.OTC",
      original: identity(pair),
      output: identity(pair),
    });
    expect(fontBackupRows(state.db.raw)).toHaveLength(1);
  },
);

it("rejects a collection alias collision across archive directories before returning choices", async () => {
  const actor = owner();
  const pair = readFileSync("tests/fixtures/managed-fonts/Pair.otc");
  const artifact = Buffer.from("bundle");
  const member = (filename: string, report: Buffer) => {
    const name = Buffer.from(filename);
    const header = Buffer.alloc(42);
    header.writeUInt16BE(name.length);
    header.writeUInt32BE(pair.length, 2);
    header.writeUInt32BE(report.length, 6);
    header.write(sha256Hex(pair), 10, "hex");
    return Buffer.concat([header, name, pair, report]);
  };
  release(artifact, {}, "Example.zip");
  actor.inspect.mockResolvedValueOnce(
    Buffer.concat([
      Buffer.from(sha256Hex(artifact), "hex"),
      Buffer.from([2]),
      member("a/Pair.OTC", collectionReport(pair)),
      member(
        "b/pair.ttc",
        Buffer.from(
          inspectionFrame("ttc", identity(pair), inspectStructure("ttc", pair)),
        ),
      ),
    ]),
  );
  await expect(
    externalFontFetch({ enabled }).acquire(actor, github),
  ).rejects.toMatchObject({ code: "FONT_FILENAME_CONFLICT" });
});

it("allows continued progress and grants a fresh registration window after the last inspection", async () => {
  const bytes = Buffer.alloc(15, 65);
  release(bytes);
  defined(replies[2]).chunks = async function* () {
    for (const b of bytes) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      clock += 19_999;
      yield Buffer.from([b]);
    }
  };
  const actor = owner();
  const fetched = await externalFontFetch({ enabled }).acquire(actor, github);
  clock += 31_000;
  const group = fetched.selectGroup();
  const state = authority();
  const store = new RendererFontStore(
    state.db,
    dirname(state.path),
    2 ** 24,
    0,
  );
  const { id } = await store.applyFamily(
    "owner",
    group,
    null,
    fontUpdateWorker(),
    actor.signal,
    () => {},
  );
  expect(state.db.fonts.inspect("owner", id).sha256).toBe(sha256Hex(bytes));
  actor.current.mockReturnValue(false);
  expect(group.check).toThrow();
});

it("reuses the verified Google index after a restart and atomically replaces it about daily", async () => {
  const state = authority();
  const open = () => externalFontFetch({ enabled, googleIndex: state.db.raw });
  const actor = owner();
  const first = open();
  google();
  await first.refreshGoogle(actor);
  expect(sent).toHaveLength(6);
  const expected = first.searchGoogle(actor, "Test");
  state.restart();
  const again = open();
  await again.refreshGoogle(actor);
  expect(again.searchGoogle(actor, "Test")).toEqual(expected);
  await again.refreshGoogle(actor);
  expect(sent).toHaveLength(6);
  const read = () =>
    state.db.raw.prepare("SELECT digest FROM font_google_index").get();
  const before = read();
  clock += 23 * 3600000;
  replies.push(json({ familyMetadataList: [] }));
  await expect(again.refreshGoogle(actor)).rejects.toThrow();
  expect(read()).toEqual(before);
  expect(again.searchGoogle(actor, "Test")).toEqual(expected);
  google();
  await again.refreshGoogle(actor);
  expect(sent).toHaveLength(13);
  state.db.raw.exec("UPDATE font_google_index SET payload=x'0000'");
  const damaged = open();
  replies.push({ status: 404, body: data });
  await expect(damaged.refreshGoogle(actor)).rejects.toMatchObject({
    code: "FONT_FETCH_MISSING",
  });
  expect(() => damaged.searchGoogle(actor, "Test")).toThrow();
});

it.each([
  [404, "FONT_FETCH_MISSING"],
  [413, "FONT_FETCH_SIZE"],
  [500, "FONT_FETCH_CONNECTION"],
  [429, "FONT_FETCH_BUSY"],
  [302, "FONT_FETCH_UNSAFE"],
] as const)("reports a safe reason for HTTP %i", async (status, code) => {
  replies.push({ status, body: Buffer.from("private details") });
  const attempt = externalFontFetch({ enabled }).acquire(owner(), github);
  await expect(attempt).rejects.toMatchObject({ code });
  await expect(attempt).rejects.not.toThrow("private details");
});
it("returns a policy failure without a request", async () => {
  await expect(
    externalFontFetch().acquire(owner(), github),
  ).rejects.toMatchObject({ code: "FONT_FETCH_DENIED" });
  expect(sent).toEqual([]);
});

it("queues concurrent additions in order and removes a cancelled waiter before DNS", async () => {
  const service = externalFontFetch({ enabled });
  const first = owner(),
    last = owner();
  const stop = new AbortController();
  const actor = { ...owner(), signal: stop.signal, progress: vi.fn() };
  const progress = vi.fn();
  release();
  release();
  const a = service.acquire(first, github);
  const b = service.acquire(actor, github);
  const c = service.acquire({ ...last, progress }, github);
  expect(actor.progress).toHaveBeenCalledWith("waiting");
  expect(progress).toHaveBeenCalledWith("waiting");
  stop.abort();
  await expect(b).rejects.toThrow();
  await Promise.all([a, c]);
  expect(actor.inspect).not.toHaveBeenCalled();
  expect(sent).toHaveLength(6);
  expect(progress.mock.calls).toEqual([["waiting"], ["fetching"]]);
  expect(defined(first.inspect.mock.invocationCallOrder[0])).toBeLessThan(
    defined(last.inspect.mock.invocationCallOrder[0]),
  );
});

it("resumes at the rate boundary and keeps every request in one transfer", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const notify: (() => void)[] = [];
    const pauses = Array.from(
      { length: 2 },
      () =>
        new Promise<void>((resolve) => {
          notify.push(resolve);
        }),
    );
    const result = withFontFetch(
      new AbortController().signal,
      () => true,
      async (session) => {
        for (let i = 0; i < 66; i++) {
          replies.push({ body: data });
          await session.get("github", "/bounded", data.length);
        }
        await expect(
          session.get("github", "/extra", data.length),
        ).rejects.toMatchObject({ code: "FONT_FETCH_SIZE" });
      },
      (state) => {
        if (state === "waiting") defined(notify.shift())();
      },
    );
    for (let i = 1; i <= 2; i++) {
      await defined(pauses[i - 1]);
      expect(sent).toHaveLength(i * 24);
      clock += 60000;
      vi.advanceTimersByTime(60000);
    }
    await result;
    expect(sent).toHaveLength(66);
  } finally {
    vi.useRealTimers();
  }
});

it("bounds continuous downloads by total time even when every chunk arrives within the idle window", async () => {
  const bytes = Buffer.alloc(16, 65);
  release(bytes);
  defined(replies[2]).chunks = async function* () {
    for (const byte of bytes) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      clock += 20_000;
      yield Buffer.from([byte]);
    }
  };
  const actor = owner();
  await expect(
    externalFontFetch({ enabled }).acquire(actor, github),
  ).rejects.toMatchObject({ code: "FONT_FETCH_CONNECTION" });
  expect(actor.inspect).not.toHaveBeenCalled();
});

it("does not expose provider details from a failed reader", async () => {
  release();
  const actor = owner();
  actor.inspect.mockRejectedValueOnce(new Error("private details"));
  const attempt = externalFontFetch({ enabled }).acquire(actor, github);
  await expect(attempt).rejects.toMatchObject({ code: "FONT_FETCH_UNSAFE" });
  await expect(attempt).rejects.not.toThrow("private details");
});

it.each([
  "private",
  "shared",
  "revoked",
  "quota",
  "changed",
  "lookup-write",
  "unavailable",
] as const)(
  "runs authenticated GitHub additions through the locked Worker and final admission (%s)",
  async (fault) => {
    const shared = fault === "shared";
    const f = await transferFixture(shared ? "admin" : "user");
    f.policy();
    if (fault === "quota") f.deps.maxUserStorageBytes = 1;
    if (fault === "lookup-write")
      f.db.raw.exec(`CREATE TEMP TRIGGER lose_lookup
      BEFORE INSERT ON font_family_lookups BEGIN SELECT RAISE(ABORT,'lookup'); END`);
    if (fault === "unavailable")
      delete defined(f.config.fontInspection).familyIntake;
    if (fault === "revoked")
      f.hook.mockImplementation(() => f.policy(2, false));
    if (fault === "changed")
      f.hook.mockImplementation(() => {
        f.db.raw.exec(
          "UPDATE font_fetch_observations SET inspection=lower(hex(randomblob(32)))",
        );
      });
    release();
    const start = () =>
      f.request("POST", "transfers", {
        scope: shared ? "shared" : "private",
        request: github,
      });
    const response = await start();
    expect(response.status).toBe(202);
    const { transferId } = (await response.json()) as { transferId: string };
    await f.processNext();
    const confirm = async (id: string) => {
      if (!shared) return;
      await f.status(id, "confirm");
      expect(
        (
          await f.request("POST", "transfers/" + id + "/selection", {
            confirm: true,
          })
        ).status,
      ).toBe(202);
    };
    await confirm(transferId);
    if (fault !== "quota" && fault !== "unavailable") await f.processNext();
    const added = shared || fault === "private";
    const status = await f.status(transferId, added ? "added" : "failed");
    expect(savedLookups(f.db)).toEqual(
      added
        ? [{ source: github.source, repositoryId: github.repositoryId }]
        : [],
    );
    expect(f.db.fonts.list("alice")).toHaveLength(added ? 1 : 0);
    expect(f.db.fonts.list("owner")).toHaveLength(shared ? 1 : 0);
    expect(f.db.fonts.pendingBytes()).toBe(0);
    if (fault === "quota") expect(status.error).toBe("USER_STORAGE_QUOTA");
    if (fault === "unavailable") expect(f.fetched).not.toHaveBeenCalled();
    if (added) {
      expect(f.fetched).toHaveBeenCalledOnce();
      expect(f.load).toHaveBeenCalledOnce();
      release();
      const duplicate = (await (await start()).json()) as {
        transferId: string;
      };
      await f.processNext();
      await confirm(duplicate.transferId);
      expect(await f.status(duplicate.transferId, "failed")).toMatchObject({
        error: "FONT_CONFLICT",
      });
      expect(f.db.fonts.list("alice")).toHaveLength(1);
    }
  },
  15000,
);

it.each(["private", "shared"] as const)(
  "reports effective automatic updates for a %s family without disclosing preferences",
  async (scope) => {
    const f = await transferFixture(scope === "shared" ? "admin" : "user");
    f.policy();
    release();
    const start = await f.request("POST", "transfers", {
      scope,
      request: github,
    });
    expect(start.status).toBe(202);
    const { transferId } = (await start.json()) as { transferId: string };
    await f.processNext();
    if (scope === "shared") {
      await f.status(transferId, "confirm");
      await f.request("POST", "transfers/" + transferId + "/selection", {
        confirm: true,
      });
    }
    await f.processNext();
    const { fontId } = await f.status(transferId, "added");
    const conform = responseContract("app");
    const read = async (credentials = f.headers) => {
      const page = (await conform(
        "GET /fonts/families",
        await f.request(
          "GET",
          "families?scope=" + scope,
          undefined,
          credentials,
        ),
        200,
      )) as { items: Record<string, unknown>[] };
      const row = defined(page.items[0]);
      expect(row.id).toBe(fontId);
      for (const field of [
        "update",
        "targetId",
        "revision",
        "automatic",
        "normalUpdates",
        "securityUpdates",
        "configured",
        "pinned",
      ])
        expect(row).not.toHaveProperty(field);
      return row;
    };
    const observe = vi.fn<NonNullable<typeof f.deps.fontUpdateActivity>>(
      () => true,
    );
    f.deps.fontUpdateActivity = observe;
    expect(await read()).toMatchObject({
      automaticActive: false,
      automaticReason: "disabled",
      last: { status: "succeeded" },
    });
    expect(observe).not.toHaveBeenCalled();
    const saved = f.saveWeekly(scope);
    delete f.deps.fontUpdateActivity;
    expect(await read()).toMatchObject({
      automaticActive: false,
      automaticReason: "unavailable",
    });
    f.deps.fontUpdateActivity = observe;
    const active = await read();
    expect(active.automaticActive).toBe(true);
    expect(active).not.toHaveProperty("automaticReason");
    expect(observe).toHaveBeenCalledWith({
      ownerId: "alice",
      fontId,
      targetId: saved.id,
      revision: saved.revision,
      scope,
      provider: github.source,
      policyRevision: 1,
    });
    observe
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(null)
      .mockImplementationOnce(() => {
        throw new Error("unavailable");
      });
    expect((await read()).automaticActive).toBe(false);
    expect((await read()).automaticActive).toBeNull();
    expect((await read()).automaticActive).toBeNull();
    observe.mockClear();
    if (scope === "shared") {
      const other = await f.session("owner");
      const snapshot = async (headers: Record<string, string>) =>
        responseContract("admin")(
          "GET /system/font-updates",
          await f.app.request("/admin/api/v1/system/font-updates", { headers }),
          200,
        );
      const links = { "X-Font-Family-Links": "1" };
      expect(await snapshot(f.headers)).not.toHaveProperty(
        "targets.0.sharedFontId",
      );
      expect(await snapshot({ ...f.headers, ...links })).toMatchObject({
        targets: [{ id: saved.id, sharedFontId: fontId }],
      });
      expect(await snapshot({ ...other, ...links })).toMatchObject({
        targets: [],
      });
      const foreign = await read(other);
      expect(foreign.automaticActive).toBeNull();
      expect(foreign.automaticReason).toBe("unavailable");
      expect(foreign).not.toHaveProperty("last");
    } else {
      f.policy(2, false);
      expect(await read()).toMatchObject({
        automaticActive: false,
        automaticReason: "denied",
      });
    }
    expect(observe).not.toHaveBeenCalled();
    expect(sent).toHaveLength(3);
  },
  15000,
);

it("exposes only names, rejects stale search selections before acquisition", async () => {
  const f = await transferFixture();
  f.policy();
  google();
  const search = async () => {
    const res = await f.request("POST", "transfers", {
      scope: "private",
      request: { source: "google-fonts", query: "Test" },
    });
    expect(res.status).toBe(202);
    return ((await res.json()) as { transferId: string }).transferId;
  };
  const id = await search();
  const before = await f.status(id, "choose");
  expect(before).toEqual({
    transferId: id,
    state: "choose",
    candidates: [{ name: "Test" }],
    total: 1,
  });
  f.policy(2, false);
  expect(
    (await f.request("POST", "transfers/" + id + "/selection", { index: 0 }))
      .status,
  ).toBe(403);
  expect(await f.status(id, "failed")).toMatchObject({
    error: "FONT_FETCH_DENIED",
  });
  expect(sent).toHaveLength(6);
  expect(f.fetched).not.toHaveBeenCalled();
  expect(f.db.fonts.list("alice")).toHaveLength(0);
});

it("cancels a browser addition in the provider queue before DNS", async () => {
  const f = await transferFixture();
  f.policy();
  // Keep the API's transfer slot occupied until the Worker returns the
  // first inspection. A second account can enter the same queue.
  const other = await f.session("owner");
  const request = { scope: "private", request: github };
  release();
  const first = await f.request("POST", "transfers", request);
  expect(first.status).toBe(202);
  const { transferId: active } = (await first.json()) as { transferId: string };
  await f.status(active, "inspecting");
  expect(lookup).toHaveBeenCalledTimes(3);
  lookup.mockClear();
  const queued = await f.request("POST", "transfers", request, other);
  expect(queued.status).toBe(202);
  const { transferId } = (await queued.json()) as { transferId: string };
  await f.status(transferId, "waiting", other);
  expect(lookup).not.toHaveBeenCalled();
  expect(
    (await f.request("DELETE", "transfers/" + transferId, undefined, other))
      .status,
  ).toBe(200);
  await f.status(transferId, "cancelled", other);
  await f.processNext();
  await f.processNext();
  await f.status(active, "added");
  expect(lookup).not.toHaveBeenCalled();
  expect(sent).toHaveLength(3);
  expect(f.fetched).toHaveBeenCalledOnce();
  expect(f.db.fonts.list("owner")).toEqual([]);
  expect(f.db.fonts.list("alice")).toHaveLength(1);
});

it("accepts the existing document preview and cancel inputs through Local MCP and the Gateway", async () => {
  const f = await localFontTool();
  f.policy();
  const sourceId = await f.documentSource();
  const { family, metadata } = google();
  replies.push(json(family), { body: metadata }, { body: data });
  const preview = f.run({
    action: "preview",
    input: { sourceId, entrypoint: "main.tex", engine: "lualatex" },
  });
  await f.processNext();
  const view = await preview;
  if (view.status !== "confirmation_required") throw new Error(view.status);
  expect(view.names).toEqual(["Test"]);
  const { reference, digest } = view;
  expect(await f.run({ action: "cancel", reference, digest })).toEqual({
    status: "cancellation_requested",
  });
  expect(f.db.fonts.list("alice")).toEqual([]);
});

async function prepareLocalCandidate() {
  const f = await localFontTool();
  f.policy();
  const { family, metadata } = google();
  replies.push(json(family), { body: metadata }, { body: data });
  const list = await f.run({
    action: "search",
    source: "google-fonts",
    query: "Test",
  });
  if (list.status !== "candidates") throw new Error(list.status);
  expect(list.candidates).toEqual([{ name: "Test" }]);
  const selecting = f.run({
    action: "select",
    reference: list.reference,
    digest: list.digest,
    index: 0,
  });
  await f.processNext();
  const view = await selecting;
  if (view.status !== "confirmation_required") throw new Error(view.status);
  expect(view.names).toEqual(["Test"]);
  expect(f.fetched).toHaveBeenCalledOnce();
  expect(f.db.fonts.list("alice")).toEqual([]);
  expect(view.digest).not.toBe(list.digest);
  const confirm = {
    action: "confirm",
    reference: view.reference,
    digest: view.digest,
  };
  return { ...f, confirm, previousDigest: list.digest };
}

it("registers through ordinary Local MCP once, recovers a lost response and pins the returned ID to a render", async () => {
  const f = await prepareLocalCandidate();
  const { confirm } = f;
  expect(await f.run({ ...confirm, digest: f.previousDigest })).toEqual({
    status: "stopped",
  });
  expect(await f.call({ ...confirm, scope: "shared" })).toMatchObject({
    isError: true,
  });
  expect(await f.call({ ...confirm, ownerUserId: "owner" })).toMatchObject({
    isError: true,
  });
  const other = await f.connect();
  expect(await other.run(confirm)).toEqual({ status: "stopped" });
  expect(f.load).not.toHaveBeenCalled();
  f.wire.loseConfirm = true;
  const registering = f.run(confirm);
  await f.processNext();
  expect(await registering).toEqual({ status: "unknown" });
  const retry = await f.run(confirm);
  if (retry.status !== "committed") throw new Error(retry.status);
  expect(await f.run({ ...confirm, action: "result" })).toEqual(retry);
  expect(await other.run({ ...confirm, action: "result" })).toEqual({
    status: "unknown",
  });
  expect(f.db.fonts.list("alice")).toMatchObject([
    { id: retry.fontIds[0], scope: "private" },
  ]);
  expect(f.db.fonts.list("owner")).toEqual([]);
  expect(f.load).toHaveBeenCalledOnce();
  expect(f.fetched).toHaveBeenCalledOnce();
  expect(await f.render(retry.fontIds)).toMatchObject([
    { sha256: sha256Hex(data), faces: [{ family: "Test" }] },
  ]);
});

it.each([
  "cancel",
  "reconnect",
  "revoke",
  "scope",
  "owner",
  "policy",
  "abort",
] as const)("does not publish after Local %s", async (reason) => {
  const f = await prepareLocalCandidate();
  const { confirm } = f;
  if (reason === "cancel") {
    expect(await f.run({ ...confirm, action: "cancel" })).toEqual({
      status: "cancellation_requested",
    });
    expect(await f.run(confirm)).toEqual({ status: "unknown" });
  } else if (reason === "reconnect") {
    await f.server.close();
    await vi.waitFor(() => expect(f.actions).toContain("disconnect"));
    const next = await f.connect();
    expect(await next.run(confirm)).toEqual({ status: "unknown" });
    expect(f.connections[1]).not.toBe(f.connections[0]);
  } else if (reason === "abort") {
    const stop = new AbortController();
    f.hook.mockImplementationOnce(() => stop.abort());
    const registering = f.post(
      {
        action: "call",
        connectionId: defined(f.connections[0]),
        input: confirm,
      },
      f.key.token,
      stop.signal,
    );
    await f.processNext();
    expect(f.hook).toHaveBeenCalledOnce();
    expect((await registering).status).toBe(403);
    expect(await f.run(confirm)).toEqual({ status: "unknown" });
  } else {
    f.hook.mockImplementationOnce(() => {
      if (reason === "revoke")
        f.db.apiKeys.revoke(f.key.id, new Date().toISOString());
      else if (reason === "scope")
        f.db.raw
          .prepare("UPDATE api_keys SET scopes_json=? WHERE id=?")
          .run(
            JSON.stringify([
              "render:create",
              "render:project:read",
              "render:fonts:read",
              "render:fonts:write",
            ]),
            f.key.id,
          );
      else if (reason === "owner")
        f.db.raw
          .prepare(
            "UPDATE users SET security_version=security_version+1 WHERE id=?",
          )
          .run("alice");
      else f.policy(2, false);
    });
    const registering = f.call(confirm);
    await f.processNext();
    expect(f.hook).toHaveBeenCalledOnce();
    expect(await registering).toMatchObject({ isError: true });
  }
  expect(f.db.fonts.list("alice")).toEqual([]);
  expect(f.db.fonts.list("owner")).toEqual([]);
});

it("registers the Google candidate from the same search and hides source revisions", async () => {
  const f = await transferFixture();
  f.policy();
  const { family, metadata } = google();
  replies.push(json(family), { body: metadata }, { body: data });
  const { transferId } = (await (
    await f.request("POST", "transfers", {
      scope: "private",
      request: { source: "google-fonts", query: "Test" },
    })
  ).json()) as { transferId: string };
  await f.status(transferId, "choose");
  expect(
    (
      await f.request("POST", "transfers/" + transferId + "/selection", {
        index: 0,
      })
    ).status,
  ).toBe(202);
  await f.processNext();
  await f.processNext();
  const { fontId } = await f.status(transferId, "added");
  const page = (await (await f.request("GET", "families")).json()) as unknown;
  expect(page).toMatchObject({
    items: [
      { id: fontId, names: ["Test"], source: "google-fonts", scope: "private" },
    ],
  });
  expect(JSON.stringify(page)).not.toContain("c".repeat(40));
  expect(savedLookups(f.db)).toEqual([
    { source: "google-fonts", family: "Test" },
  ]);
  const path = f.deps.storageRoot + "/restored.db";
  f.db.raw.prepare("VACUUM INTO ?").run(path);
  const restored = new RendererDatabase(path);
  try {
    restored.migrate();
    expect(savedLookups(restored)).toEqual(savedLookups(f.db));
    expect(fontBackupRows(restored.raw)).toEqual(fontBackupRows(f.db.raw));
    expect(() =>
      restored.raw.exec("DELETE FROM font_family_lookups"),
    ).toThrow();
    restored.raw.exec(
      "UPDATE font_fetch_observations SET inspection=lower(hex(randomblob(32)))",
    );
    expect(() => fontBackupRows(restored.raw)).toThrow(/lookup/);
  } finally {
    restored.close();
  }
}, 15000);

it("remembers inspected bytes after a policy change even when sharing was cancelled", async () => {
  const f = await transferFixture("admin");
  f.policy();
  const start = async () =>
    (
      (await (
        await f.request("POST", "transfers", {
          scope: "shared",
          request: github,
        })
      ).json()) as { transferId: string }
    ).transferId;
  release();
  const id = await start();
  await f.processNext();
  await f.status(id, "confirm");
  await f.request("DELETE", "transfers/" + id);
  await f.status(id, "cancelled");
  f.policy(2);
  release(Buffer.from("replacement"));
  expect(await f.status(await start(), "failed")).toMatchObject({
    error: "FONT_FETCH_UNSAFE",
  });
  expect(f.fetched).toHaveBeenCalledOnce();
  expect(f.load).not.toHaveBeenCalled();
  expect(f.db.fonts.list("alice")).toEqual([]);
}, 12000);

async function weeklyFixture(role: "admin" | "user" = "admin") {
  const manager = new UpdateManagerClient(
    "/run/latex-renderer/test.sock",
    "x".repeat(32),
  );
  const event = { ...tick, at: new Date(Date.now() - day).toISOString() };
  const state = vi
    .spyOn(manager, "state")
    .mockImplementation(() =>
      Promise.resolve({ ...idle, refreshEvents: [event] }),
    );
  const f = await transferFixture(role, (deps) => {
    deps.updateManager = manager;
  });
  const runtime = defined(f.runtime);
  await runtime.tick();
  expect(state).not.toHaveBeenCalled();
  expect(requests).toHaveLength(0);
  const scope = role === "admin" ? "shared" : "private";
  f.policy(1, role === "user");
  release();
  const response = await f.request("POST", "transfers", {
    scope,
    request: github,
  });
  const { transferId } = (await response.json()) as { transferId: string };
  await f.processNext();
  if (scope === "shared") {
    await f.status(transferId, "confirm");
    await f.request("POST", "transfers/" + transferId + "/selection", {
      confirm: true,
    });
  }
  await f.processNext();
  const { fontId } = await f.status(transferId, "added");
  const disable = () =>
    f.db.settings.upsert(
      fontFetchPolicyKey,
      {
        enabled: false,
        providers: [github.source],
        allowUsers: false,
        revision: 2,
      },
      "owner",
      new Date().toISOString(),
    );
  const active = async () => {
    const page = (await (
      await f.request("GET", "families?scope=" + scope)
    ).json()) as { items: { automaticActive: boolean | null }[] };
    return defined(page.items[0]).automaticActive;
  };
  return { f, runtime, event, state, fontId, disable, active };
}

it("allows regular users to download personal fonts without scheduling weekly checks", async () => {
  const { f, runtime, event, state, active } = await weeklyFixture("user");
  const saved = f.saveWeekly("private");
  const before = requests.length;
  event.at = new Date().toISOString();
  await runtime.tick();
  expect(state).toHaveBeenCalled();
  expect(requests).toHaveLength(before);
  expect(await active()).toBe(false);
  expect(new FontUpdates(f.db.raw).history(saved.id)).toHaveLength(1);
}, 15000);

function weeklyRelease(bytes = Buffer.from("replacement")) {
  clock += 120000;
  release(bytes, {
    id: 24,
    url: api + "24",
    tag_name: "v2.0",
    assets: [
      {
        id: 92,
        state: "uploaded",
        url: api + "assets/92",
        name: "Example.ttf",
        size: bytes.length,
        digest: "sha256:" + sha256Hex(bytes),
      },
    ],
  });
  replies.unshift(defined(replies[0]), defined(replies[1]));
}

it.each([
  "publish",
  "revoked",
  "cutover",
  "interrupted",
  "security",
  "stop",
] as const)(
  "runs weekly family replacement from API startup through both Worker checks (%s)",
  async (fault) => {
    const { f, runtime, event, state, fontId, disable, active } =
      await weeklyFixture();
    const saved = f.saveWeekly("shared");
    const before = requests.length;
    await runtime.tick();
    expect(await active()).toBeNull();
    event.at = new Date().toISOString();
    expect(requests).toHaveLength(before);
    weeklyRelease();
    f.hook.mockImplementation(() => {
      if (fault === "interrupted")
        f.db.raw.exec(`CREATE TEMP TRIGGER interrupt_switch
        BEFORE UPDATE OF status ON font_update_operations WHEN OLD.status='running'
        BEGIN SELECT RAISE(ABORT,'interrupted'); END`);
      if (fault === "revoked") disable();
      if (fault === "stop") void runtime.stop();
      if (fault === "security")
        f.db.raw
          .prepare(
            "UPDATE users SET security_version=security_version+1 WHERE id=?",
          )
          .run("alice");
      if (fault === "cutover")
        state.mockResolvedValue({ ...idle, activeOperationId: "updop_other" });
    });
    const pass = runtime.tick();
    expect(runtime.tick()).toBe(pass);
    await f.processNext();
    await f.processNext();
    await pass;
    if (fault === "interrupted") {
      f.db.raw.exec("DROP TRIGGER interrupt_switch");
      const count = requests.length;
      expect(new FontUpdates(f.db.raw).history(saved.id)[0]?.status).toBe(
        "running",
      );
      await runtime.stop();
      const uid = defined(process.geteuid?.());
      const resumed = defined(
        await startFontServices(
          f.deps,
          undefined,
          uid,
          fontInputs(f.deps.storageRoot, uid),
        ),
      );
      onTestFinished(async () => {
        await resumed.stop();
      });
      resumed.start();
      await resumed.tick();
      await resumed.tick();
      expect(new FontUpdates(f.db.raw).history(saved.id)[0]?.error).toBe(
        "cancelled",
      );
      expect(requests).toHaveLength(count);
    }
    const history = new FontUpdates(f.db.raw).history(saved.id);
    const success = fault === "publish";
    expect(history[0]).toMatchObject({
      type: "automatic-apply",
      status: success ? "succeeded" : "failed",
    });
    expect(history[1]?.role).toBe(success ? "last_good" : "active");
    expect(savedLookups(f.db)).toHaveLength(success ? 2 : 1);
    const [visible] = f.db.fonts.families("alice", "shared", "", 10);
    expect(visible?.id === fontId).toBe(!success);
    expect(f.db.fonts.pendingBytes()).toBe(0);
    expect(f.fetched).toHaveBeenCalledTimes(2);
    expect(f.load).toHaveBeenCalledTimes(2);
    if (success) {
      expect(await active()).toBe(true);
      const count = requests.length;
      await runtime.tick();
      event.id = "2".repeat(32);
      await runtime.tick();
      expect(requests).toHaveLength(count);
      expect(new FontUpdates(f.db.raw).history(saved.id)).toHaveLength(2);
      disable();
      expect(await active()).toBe(false);
    }
    await runtime.stop();
    if (fault !== "security" && fault !== "interrupted")
      expect(await active()).toBe(false);
  },
  20000,
);

it("refuses an ambiguous latest release before choosing or downloading an asset", async () => {
  const actor = owner();
  const assets = [91, 92].map((id) => ({
    id,
    state: "uploaded",
    url: api + "assets/" + String(id),
    name: String(id) + ".ttf",
    size: data.length,
    digest: "sha256:" + sha256Hex(data),
  }));
  release(data, { assets });
  replies.pop();
  await expect(
    externalFontFetch({ enabled }).currentFamily(
      actor,
      { source: github.source, repositoryId: 45 },
      ["Test"],
    ),
  ).rejects.toThrow();
  expect(sent).toEqual([
    "/repositories/45",
    "/repos/Example/Demo/releases/latest",
  ]);
  expect(actor.inspect).not.toHaveBeenCalled();
});

it("stops before inspection when the target setting changes during discovery", async () => {
  const { f, runtime, event } = await weeklyFixture();
  event.at = new Date().toISOString();
  const { id, revision } = f.saveWeekly("shared");
  const updates = new FontUpdates(f.db.raw);
  replies.push({
    ...json({ id: 45, full_name: github.repository, private: false }),
    onRead() {
      updates.configure(id, revision, {
        enabled: true,
        normal: false,
        security: false,
        pin: "preserve",
      });
    },
  });
  await runtime.tick();
  await runtime.tick();
  expect(sent.at(-1)).toBe("/repositories/45");
  expect(f.fetched).toHaveBeenCalledOnce();
  expect(updates.history(id)).toHaveLength(1);
}, 15000);

it("skips a pinned target and avoids repeating an unchanged family on every tick", async () => {
  const { f, runtime, event } = await weeklyFixture();
  event.at = new Date().toISOString();
  const { id, revision } = f.saveWeekly("shared");
  const updates = new FontUpdates(f.db.raw);
  const active = f.db.raw
    .prepare(
      "SELECT pin_json FROM font_update_operations WHERE target_id=? AND role='active'",
    )
    .get(id);
  const pin = fontSourceSchema.parse(JSON.parse(String(active?.pin_json)));
  const settings = { enabled: true, normal: true, security: false };
  const pinned = updates.configure(id, revision, { ...settings, pin });
  const before = requests.length;
  await runtime.tick();
  expect(requests).toHaveLength(before);
  updates.configure(id, pinned.revision, { ...settings, pin: null });
  release();
  replies.unshift(defined(replies[0]), defined(replies[1]));
  const pass = runtime.tick();
  await f.processNext();
  await pass;
  expect(f.fetched).toHaveBeenCalledTimes(2);
  expect(f.load).toHaveBeenCalledOnce();
  event.id = "4".repeat(32);
  await runtime.tick();
  expect(updates.history(id)).toHaveLength(1);
  expect(requests).toHaveLength(before + 5);
}, 15000);

it("invalidates GitHub candidates after cancellation and checks policy revision on selection", async () => {
  const f = await transferFixture();
  f.policy();
  const start = async () => {
    githubList();
    const reply = await f.request("POST", "transfers", {
      scope: "private",
      request: { source: github.source, query: github.repository, offset: 1 },
    });
    const { transferId } = (await reply.json()) as { transferId: string };
    expect(await f.status(transferId, "choose")).toMatchObject({
      total: 2,
      candidates: [{ name: "Other.ttf", latest: false }],
    });
    return transferId;
  };
  const old = await start();
  await f.request("DELETE", "transfers/" + old);
  await f.status(old, "cancelled");
  const next = await start();
  const select = (id: string) =>
    f.request("POST", "transfers/" + id + "/selection", { index: 0 });
  expect((await select(old)).status).toBe(409);
  f.policy(2);
  expect((await select(next)).status).toBe(403);
  await f.status(next, "failed");
  expect(sent).toHaveLength(6);
});
function githubList() {
  release();
  const [repo, latest] = replies.splice(0, 3);
  const row = JSON.parse(defined(latest).body.toString()) as Record<
    string,
    unknown
  >;
  const other = {
    ...row,
    id: 22,
    url: api + "22",
    tag_name: "v0.9",
    assets: [
      {
        id: 90,
        state: "uploaded",
        url: api + "assets/90",
        name: "Other.ttf",
        size: data.length,
        digest: "sha256:" + sha256Hex(data),
      },
    ],
  };
  replies.push(
    defined(repo),
    defined(latest),
    json([other, { ...row, id: 25, prerelease: true }, row]),
  );
}
it("lists only eligible GitHub assets, binds a page to this login and rejects changed metadata before downloading", async () => {
  const f = await transferFixture();
  f.policy();
  githubList();
  const start = await f.request("POST", "transfers", {
    scope: "private",
    request: { source: github.source, query: "example/demo" },
  });
  const { transferId } = (await start.json()) as { transferId: string };
  const path = "transfers/" + transferId;
  const before = await f.status(transferId, "choose");
  expect(before).toEqual({
    transferId,
    state: "choose",
    total: 2,
    candidates: [
      { name: "Example.ttf", release: "v1.0", latest: true },
      { name: "Other.ttf", release: "v0.9", latest: false },
    ],
  });
  await responseContract("app")(
    "GET /fonts/transfers/{transferId}",
    await f.request("GET", path),
    200,
  );
  expect(sent).toEqual([
    "/repos/example/demo",
    "/repos/Example/Demo/releases/latest",
    "/repos/Example/Demo/releases",
  ]);
  const choose = (body: object, headers = f.headers) =>
    f.request("POST", path + "/selection", body, headers);
  expect((await choose({ index: 0 }, await f.session())).status).toBe(404);
  expect((await choose({ index: 0, assetId: 91 })).status).toBe(400);
  expect((await choose({ index: 0, subset: "latin" })).status).toBe(409);
  expect((await choose({ index: 2 })).status).toBe(409);
  release(Buffer.from("change"));
  expect((await choose({ index: 0 })).status).toBe(202);
  expect(await f.status(transferId, "failed")).toMatchObject({
    error: "FONT_FETCH_UNSAFE",
  });
  expect(sent.at(-1)).toBe("/repos/Example/Demo/releases/23");
  expect((await choose({ index: 1 })).status).toBe(409);
  expect(f.fetched).not.toHaveBeenCalled();
});

it("bounds Fontsource pages and retains only the original subsets for a single selection", async () => {
  const service = externalFontFetch({
    enabled,
    fontsource: authority().db.raw,
  });
  const rows = Array.from({ length: 65 }, (_, i) => ({
    id: "demo-" + String(i),
    family: "Demo " + String(i).padStart(2, "0"),
    license: "OFL-1.1",
    subsets: ["latin", "japanese"],
  }));
  const actor = owner();
  const search = (offset = 0) => {
    replies.push(json(rows));
    return service.search(actor, "fontsource", "EmO", offset);
  };
  const first = await search();
  expect(first.total).toBe(65);
  expect(first.candidates).toHaveLength(64);
  const last = await search(64);
  expect(last.candidates).toEqual([
    { name: "Demo 64", license: "OFL-1.1", subsets: ["latin", "japanese"] },
  ]);
  Object.assign(defined(last.candidates[0]), { subsets: ["fake"] });
  await expect(last.select(0, "fake")).rejects.toThrow();
  await expect(last.select(0, "latin")).rejects.toThrow();
  expect((await search(65)).candidates).toEqual([]);
  clock += 90001;
  await expect(first.select(0, "latin")).rejects.toThrow();
  const revoked = await search();
  actor.current.mockReturnValue(false);
  await expect(revoked.select(0, "latin")).rejects.toMatchObject({
    code: "FONT_FETCH_DENIED",
  });
  expect(sent).toEqual(Array<string>(4).fill("/v1/fonts"));
});

it("searches only the local signed Debian index and rejects a changed stream or a stale floor", async () => {
  const now = Math.floor(Date.now() / 1000) * 1000;
  const fixture = debianFixture(now);
  const { signed } = signedDebian(fixture, now);
  signed();
  const bytes = defined(replies.pop()).body;
  const packages = fixture.metadata().packages.bytes;
  const { db } = authority();
  const service = externalFontFetch({
    enabled,
    debianIndex: db.raw,
    debian: {
      ...fixture.policy,
      localRelease: () =>
        Promise.resolve({
          inRelease: { path: "dists/fixture/InRelease", bytes },
        }),
      packages: () => Promise.resolve({ chunks: [packages] }),
    },
  });
  const actor = owner();
  const search = () => service.search(actor, "debian-main", "AxI");
  const result = await search();
  expect(result.candidates).toEqual([{ name: "fonts-axis" }]);
  packages.write("other", packages.indexOf("fonts"));
  await expect(search()).rejects.toThrow();
  db.raw.exec("UPDATE font_debian_releases SET release_date=release_date+1000");
  await expect(result.select(0)).rejects.toThrow();
  expect(sent).toEqual([]);
  expect(actor.inspect).not.toHaveBeenCalled();
});

it("checks both settings, rejects a changed repository and resumes after a new scheduled check", async () => {
  const { f, runtime, event, disable, active } = await weeklyFixture();
  event.at = new Date().toISOString();
  const before = requests.length;
  await runtime.tick();
  expect(await active()).toBe(false);
  const saved = f.saveWeekly("shared");
  disable();
  await runtime.tick();
  expect(requests).toHaveLength(before);
  f.policy(3, false);
  replies.push(json({ id: 46, full_name: github.repository, private: false }));
  await runtime.tick();
  await runtime.tick();
  expect(sent.slice(before)).toEqual(["/repositories/45"]);
  expect(new FontUpdates(f.db.raw).history(saved.id)).toHaveLength(1);
  event.id = "3".repeat(32);
  weeklyRelease();
  const pass = runtime.tick();
  await f.processNext();
  await f.processNext();
  await pass;
  expect(new FontUpdates(f.db.raw).history(saved.id)[0]).toMatchObject({
    role: "active",
    type: "automatic-apply",
    requestedVersion: "v2.0",
  });
  expect(await active()).toBe(true);
}, 20000);

async function personalTransfer(kind: "render" | "mcp" = "mcp") {
  const f = await transferFixture();
  const deps = { ...f.deps, storageRoot: f.config.storageRoot };
  for (const [id, ownerUserId] of [
    ["local", "alice"],
    ["other", "owner"],
  ] as const)
    f.db.serviceAccounts.insert({
      id,
      name: id,
      ownerUserId,
      clientType: "mcp",
      timestamp: new Date().toISOString(),
    });
  const base = {
    userId: "alice",
    securityVersion: defined(f.db.users.get("alice")).security_version,
    connectionId: "connection",
  };
  const principal: PersonalFontIdentity =
    kind === "mcp"
      ? { ...base, kind, scopes: fontToolScopes }
      : {
          ...base,
          kind,
          scopes: localFontPreparationScopes,
          serviceAccountId: "local",
        };
  const tool = createPersonalFontTool(deps);
  onTestFinished(() => tool.dispose());
  const abort = new AbortController();
  const context = {
    signal: abort.signal,
    authorize: vi.fn<() => PersonalFontIdentity | undefined>(() => principal),
  };
  const call = (value: unknown) => tool.handle(value, context);
  const search = {
    action: "search",
    source: github.source,
    query: github.repository,
  };
  async function prepare() {
    githubList();
    const page = await call(search);
    if (page.status !== "candidates") throw new Error("Missing candidates");
    expect(page.candidates).toHaveLength(2);
    const { reference, digest } = page;
    release();
    const selecting = call({ action: "select", reference, digest, index: 0 });
    await f.processNext();
    const ready = await selecting;
    if (ready.status !== "confirmation_required")
      throw new Error("Missing inspection");
    expect(ready.names).toEqual(["Test"]);
    expect(ready.digest).not.toBe(digest);
    expect(f.db.fonts.list("alice")).toEqual([]);
    return { action: "confirm", reference, digest: ready.digest };
  }
  return { ...f, deps, tool, context, principal, abort, call, search, prepare };
}

it.each(["render", "mcp"] as const)(
  "returns one private render ID after lost %s replies, including across tool instances",
  async (kind) => {
    const f = await personalTransfer(kind);
    expect(await f.call(f.search)).toEqual({ status: "stopped" });
    f.policy(1, false);
    expect(await f.call(f.search)).toEqual({ status: "stopped" });
    f.policy(2);
    f.context.authorize.mockReturnValueOnce({
      ...f.principal,
      scopes: ["mcp", "render:create"],
    });
    expect(await f.call(f.search)).toEqual({ status: "stopped" });
    expect(sent).toEqual([]);
    const confirm = await f.prepare();
    for (const other of [
      { ...f.principal, connectionId: "replaced" },
      kind === "render"
        ? { ...f.principal, userId: "owner", serviceAccountId: "other" }
        : { ...f.principal, userId: "owner" },
    ]) {
      expect(
        await f.tool.handle(confirm, { ...f.context, authorize: () => other }),
      ).toEqual({ status: "stopped" });
    }
    for (const change of [
      { index: 1 },
      { scope: "shared" },
      { digest: sha256Hex("changed") },
      { userId: "owner" },
    ])
      expect(await f.call({ ...confirm, ...change })).toEqual({
        status: "stopped",
      });
    const first = f.call(confirm);
    expect(await f.call(confirm)).toEqual({ status: "unknown" });
    await f.processNext();
    await first;
    f.tool.dispose();
    const retry = createPersonalFontTool(f.deps);
    onTestFinished(() => retry.dispose());
    const result = { ...confirm, action: "result" };
    const reply = await retry.handle(result, f.context);
    if (reply.status !== "committed") throw new Error("Missing registration");
    expect(reply.fontIds).toHaveLength(1);
    expect(await retry.handle(confirm, f.context)).toEqual(reply);
    expect(
      await retry.handle(result, {
        ...f.context,
        authorize: () => ({ ...f.principal, connectionId: "other" }),
      }),
    ).toEqual({ status: "unknown" });
    expect(f.db.fonts.list("alice")).toMatchObject([
      { id: reply.fontIds[0], scope: "private" },
    ]);
    expect(f.db.fonts.list("owner")).toEqual([]);
    f.db.transaction(() =>
      validateFontSelection(f.db, "alice", "lualatex", reply.fontIds),
    );
    expect(savedLookups(f.db)).toEqual([
      { source: "github-releases", repositoryId: 45 },
    ]);
    expect(f.fetched).toHaveBeenCalledOnce();
    expect(f.load).toHaveBeenCalledOnce();
    expect(
      f.db.raw.prepare("SELECT id FROM font_update_operations").all(),
    ).toHaveLength(1);
  },
  15000,
);

it("expires an inspected family before Worker load even if timer delivery is late", async () => {
  const f = await personalTransfer();
  f.policy();
  const confirm = await f.prepare();
  clock += 90001;
  expect(await f.call(confirm)).toEqual({ status: "stopped" });
  expect(f.load).not.toHaveBeenCalled();
  expect(f.db.fonts.list("alice")).toEqual([]);
});

it.each([
  "cancel",
  "disconnect",
  "abort",
  "revoke",
  "policy",
  "observation",
  "transaction",
] as const)(
  "stops personal family activation during Worker load or final write (%s)",
  async (fault) => {
    const f = await personalTransfer();
    f.policy();
    const confirm = await f.prepare();
    const cancel = { ...confirm, action: "cancel" };
    let cancellation: ReturnType<typeof f.call> | undefined;
    f.hook.mockImplementation(() => {
      switch (fault) {
        case "cancel":
          cancellation = f.call(cancel);
          break;
        case "disconnect":
          f.tool.disconnect(f.principal.connectionId);
          break;
        case "abort":
          f.abort.abort();
          break;
        case "revoke":
          f.context.authorize.mockReturnValue(undefined);
          break;
        case "policy":
          f.policy(2, false);
          break;
        case "observation":
          f.db.raw.exec(
            "UPDATE font_fetch_observations SET inspection=lower(hex(randomblob(32)))",
          );
          break;
        case "transaction":
          f.context.authorize.mockImplementation(() =>
            f.db.raw.isTransaction &&
            f.db.raw.prepare("SELECT 1 FROM font_family_lookups").get()
              ? undefined
              : f.principal,
          );
          break;
      }
    });
    const pending = f.call(confirm);
    await f.processNext();
    expect((await pending).status).not.toBe("committed");
    if (fault === "cancel")
      expect(await cancellation).toEqual({ status: "cancellation_requested" });
    expect(f.hook).toHaveBeenCalledOnce();
    expect(f.db.fonts.list("alice")).toEqual([]);
    expect(savedLookups(f.db)).toEqual([]);
    expect(f.db.fonts.pendingBytes()).toBe(0);
    expect(await f.call(confirm)).toEqual({ status: "unknown" });
  },
  15000,
);

it("rejects a release changed after search, a stale choice and an invented Fontsource subset", async () => {
  const f = await personalTransfer();
  f.policy();
  githubList();
  const page = await f.call(f.search);
  if (page.status !== "candidates") throw new Error("Missing candidates");
  const pick = {
    action: "select",
    index: 0,
    reference: page.reference,
    digest: page.digest,
  };
  release(Buffer.from("replaced"));
  expect(await f.call(pick)).toEqual({ status: "stopped" });
  replies.length = 0;
  expect(await f.call({ ...pick, index: 1 })).toEqual({ status: "stopped" });
  replies.push(
    json([{ id: "demo", family: "Test", subsets: ["latin"], license: "OFL" }]),
  );
  const other = await f.call({
    action: "search",
    source: "fontsource",
    query: "test",
  });
  if (other.status !== "candidates")
    throw new Error("Missing Fontsource candidates");
  expect(other.candidates[0]?.license).toBe("OFL");
  other.candidates[0]?.subsets?.push("invented");
  expect(
    await f.call({
      ...pick,
      reference: other.reference,
      digest: other.digest,
      subset: "invented",
    }),
  ).toEqual({ status: "stopped" });
  expect(f.fetched).not.toHaveBeenCalled();
  expect(f.db.fonts.list("alice")).toEqual([]);
});

it("binds Google selection to its page and cancels the inspected family before staging", async () => {
  const f = await personalTransfer();
  f.policy();
  const { family, metadata } = google();
  const page = await f.call({
    action: "search",
    source: "google-fonts",
    query: "test",
  });
  if (page.status !== "candidates")
    throw new Error("Missing Google candidates");
  const { reference, digest } = page;
  replies.push(json(family), { body: metadata }, { body: data });
  const selecting = f.call({ action: "select", index: 0, reference, digest });
  await f.processNext();
  const ready = await selecting;
  if (ready.status !== "confirmation_required")
    throw new Error("Missing Google inspection");
  expect(await f.call({ action: "confirm", reference, digest })).toEqual({
    status: "stopped",
  });
  expect(
    await f.call({ action: "cancel", reference, digest: ready.digest }),
  ).toEqual({ status: "cancellation_requested" });
  expect(
    await f.call({ action: "confirm", reference, digest: ready.digest }),
  ).toEqual({ status: "unknown" });
  expect(f.load).not.toHaveBeenCalled();
  expect(f.db.fonts.list("alice")).toEqual([]);
});

it("binds a document preview to its owner and the original ZIP through confirmation", async () => {
  const f = await personalTransfer();
  f.policy();
  const store = new RendererSourceStore(
    f.db,
    f.deps.storageRoot,
    DEFAULT_RESOURCE_LIMITS,
    f.deps.maxUserStorageBytes,
  );
  const path = "main.tex";
  const archive = await zipFiles(
    [{ path, bytes: Buffer.from("\\setmainfont{Test}") }],
    store.zipLimits(),
  );
  const source = await store.storeReadySource("alice", archive, [path], {
    oneOffDownload: false,
  });
  const request = {
    action: "preview",
    input: { sourceId: source.id, entrypoint: path, engine: "lualatex" },
  };
  expect(
    await f.tool.handle(request, {
      ...f.context,
      authorize: () => ({ ...f.principal, userId: "owner" }),
    }),
  ).toEqual({ status: "stopped" });
  expect(sent).toEqual([]);
  const { family, metadata } = google();
  replies.push(json(family), { body: metadata }, { body: data });
  const preview = f.call(request);
  await f.processNext();
  const ready = await preview;
  if (ready.status !== "confirmation_required")
    throw new Error("Missing preview");
  const { reference, digest } = ready;
  f.db.raw
    .prepare("UPDATE sources SET sha256=? WHERE id=?")
    .run(sha256Hex("other"), source.id);
  expect(
    (await f.call({ action: "confirm", reference, digest })).status,
  ).not.toBe("committed");
  expect(f.db.fonts.list("alice")).toEqual([]);
  expect(f.load).not.toHaveBeenCalled();
});

it("uses the selected Fontsource subset, checks WOFF2 and returns the registered family ID", async () => {
  const f = await personalTransfer();
  f.policy();
  const { api, file, response, output } = fontsourceDownload();
  api.variants["400"].normal.latin.url.woff2 =
    "https://cdn.jsdelivr.net/fontsource/fonts/demo@1.2.3/latin-400-normal.woff2";
  const detail = { ...api, packages: { static: api.npmVersion } };
  replies.push(json([api]), json(detail), json({ files: [file] }), {
    body: data,
  });
  f.fetched.mockResolvedValueOnce(response);
  const page = await f.call({
    action: "search",
    source: "fontsource",
    query: "Test",
  });
  if (page.status !== "candidates") throw new Error("Missing Fontsource page");
  const selecting = f.call({
    action: "select",
    reference: page.reference,
    digest: page.digest,
    index: 0,
    subset: "latin",
  });
  await f.processNext();
  const ready = await selecting;
  if (ready.status !== "confirmation_required")
    throw new Error("Missing Fontsource inspection");
  const registering = f.call({
    action: "confirm",
    reference: ready.reference,
    digest: ready.digest,
  });
  await f.processNext();
  const done = await registering;
  if (done.status !== "committed")
    throw new Error("Missing Fontsource registration");
  expect(f.db.fonts.inspect("alice", defined(done.fontIds[0]))).toMatchObject({
    scope: "private",
    sha256: sha256Hex(output),
  });
  expect(savedLookups(f.db)).toEqual([
    { source: "fontsource", id: "demo", subset: "latin", format: "woff2" },
  ]);
});
