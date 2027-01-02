import { readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { RendererDatabase } from "@latex-renderer/database";
import type { FontSupplyReview } from "../packages/contracts/src/font-supply.js";
import {
  bindFontSupply,
  fontSupplyAdmission,
  fontSupplyGeneration,
  issueFontSupply,
  type FontSupplyOwner,
  inspectionFrame,
  parseDispatch,
  prepareFontArchive,
  prepareFontSupply,
  supplyReplyPrefix,
} from "../packages/database/src/font-handoff.js";
import { sha256Hex } from "@latex-renderer/shared";
import { loadWorkerConfig } from "../apps/renderer-worker/src/config.js";
import * as reader from "../apps/renderer-worker/src/font-inspection.js";
import {
  nextFontRequest,
  processFontRequest,
} from "../apps/renderer-worker/src/font-intake.js";
import { fontLeaseId } from "../apps/renderer-worker/src/font-recovery.js";
import * as demand from "../deploy/scripts/worker-demand.mjs";
import * as parser from "../packages/renderer-core/src/font-parser.js";
import {
  dispatchApprovedFontSupply,
  dispatchFontSupply,
} from "../packages/renderer-core/src/font-supply-dispatch.js";
import { zipIntakeWorkspaces } from "./fixtures/zip-intake.js";
import { defined } from "./helpers/assert-defined.js";
import { archiveResponse } from "./helpers/font-archive.js";
import { authority } from "./helpers/fontsource.js";
import { declaration, identity } from "./helpers/web-font.js";

const uid = defined(process.geteuid?.());
const original = Buffer.from("opaque\noriginal");
const artifact = Buffer.from("opaque outer\nbytes");
const output = Buffer.from([0, 255, 10, 13, 0, 10]);
const face = {
  index: 0,
  family: "Demo",
  style: "Regular",
  postScriptName: "Demo-Regular",
  weight: 400,
};
const details = {
  width: 5,
  ...face,
  slant: "upright",
  version: "1",
  variable: false,
  colorTables: [],
  math: false,
  verticalMetrics: true,
  fsType: 0,
  outlines: "truetype",
};
const frame = inspectionFrame("ttf", identity(output), [details]);
const decoder = "glyf+loca+hmtx 20261224T235959Z 1.2-3 4.5-6 " + "b".repeat(64);
const cmap = "c".repeat(64);
const now = 1800000000000;

function review(format: string): FontSupplyReview {
  const entry = declaration("Demo." + format, original);
  entry.license.basis = "review";
  return {
    userId: "owner",
    operationId: "approved-selection",
    claimId: "01234567-1234-4abc-8abc-0123456789ab",
    reviewSha256: sha256Hex("offline approval"),
    observedAt: now - 1,
    expiresAt: now + 60000,
    supply: {
      member: null,
      output: identity(output),
      entry: {
        ...entry,
        source: {
          source: "fontsource",
          itemId: "demo",
          version: "1.0.0",
          artifact: entry.original,
        },
        faces: [{ ...face }],
        engines: ["lualatex", "xelatex"],
      },
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

type Archive = "github-releases" | "debian-main";

function archiveReview(format: string, source: Archive) {
  const approval = review(format);
  const { supply } = approval;
  supply.entry.source.source = source;
  supply.entry.source.artifact = identity(artifact);
  supply.member =
    (source === "debian-main" ? "usr/share/fonts/" : "release/") +
    "別名." +
    format;
  if (!format.startsWith("woff")) supply.output = identity(original);
  return approval;
}

function archiveRecord(name: string, report: Buffer, bytes = original) {
  return archiveResponse(name, report, bytes);
}

function operation(db: RendererDatabase, selected = review("woff2")) {
  const { userId, operationId, observedAt, expiresAt, supply, reviewSha256 } =
    selected;
  const sessionHash = sha256Hex("session");
  const timestamp = new Date(now).toISOString();
  db.browserAuth.insertSession({
    token_hash: sessionHash,
    user_id: userId,
    user_security_version: 1,
    auth_mode: "password",
    identity_id: null,
    csrf_hash: sha256Hex("csrf"),
    created_at: timestamp,
    last_seen_at: timestamp,
    revoked_at: null,
    idle_expires_at: new Date(expiresAt).toISOString(),
    absolute_expires_at: new Date(expiresAt).toISOString(),
  });
  const approved = { observedAt, expiresAt, supply, reviewSha256 };
  const grant: NonNullable<ReturnType<FontSupplyOwner["current"]>> = {
    userId,
    operationId,
    generation: fontSupplyGeneration(db),
    securityVersion: 1,
    rendering: false,
    fromDocument: false,
    selection: structuredClone(approved),
    deadline: now + 30000,
    credential: { type: "user", sessionHash },
  };
  const owner = {
    current: vi.fn<FontSupplyOwner["current"]>(() => grant),
    approved: vi.fn<FontSupplyOwner["approved"]>(() => approved),
  };
  return { owner, grant, approved, sessionHash, timestamp };
}

function fixture(format = "woff2", workerUid = uid, archive?: Archive) {
  const { db, path } = authority();
  const storageRoot = dirname(path);
  vi.stubEnv("RENDERER_RUNTIME_MODE", "classic");
  vi.stubEnv("WORKER_IDLE_ENABLED", "true");
  vi.stubEnv("STORAGE_ROOT", storageRoot);
  vi.stubEnv("DATABASE_PATH", path);
  vi.stubEnv("RENDERER_IMAGE", "sha256:" + "a".repeat(64));
  vi.stubEnv("RENDERER_SECCOMP_PROFILE", join(storageRoot, "profile"));
  const config = {
    ...loadWorkerConfig(null, null),
    fontInspection: { apiUid: uid },
  };
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  const controller = new AbortController();
  const shutdown = new AbortController();
  const api = archive ? archiveReview(format, archive) : review(format);
  if (format === "otc" && !archive) {
    api.supply.entry.source.source = "github-releases";
    api.supply.output = identity(original);
  }
  const worker = structuredClone(api);
  const current = vi.fn<() => FontSupplyReview | undefined>(() => api);
  let claimed = false;
  const admission = {
    db,
    signal: controller.signal,
    current: vi.fn<() => FontSupplyReview | undefined>(() => worker),
    claim: vi.fn((id: string) => {
      if (id !== worker.claimId || claimed) return false;
      claimed = true;
      return true;
    }),
  };
  const receipt = [
    format === "woff2" ? 2 : 1,
    format,
    original.length,
    sha256Hex(original),
    process.versions.node,
    format === "otc"
      ? "-"
      : format === "woff"
        ? process.versions.zlib
        : defined(process.versions.brotli),
    format === "otc" ? "ttc" : "ttf",
    ...(format === "woff2" ? [decoder] : []),
    "7:" + cmap,
  ].join(" ");
  const rawFrame = inspectionFrame(
    format === "otc" ? "ttc" : format,
    identity(original),
    [details],
  );
  // OTC keeps the original bytes. Only web fonts append a decoded payload.
  const response = (
    header = receipt,
    report = format === "otc" ? rawFrame : frame,
    bytes = format === "otc" ? Buffer.alloc(0) : output,
  ) => Buffer.concat([Buffer.from(header + "\n" + report + "\n"), bytes]);
  const body = () =>
    archiveRecord(
      defined(api.supply.member),
      format.startsWith("woff") || format === "otc"
        ? response()
        : Buffer.from(rawFrame),
    );
  const host = vi.spyOn(parser, "inspectFont").mockImplementation(() => {
    throw new Error("Host parser called");
  });
  const legacy = vi
    .spyOn(reader, "inspectFontIsolated")
    .mockRejectedValue(new Error("Wrong protocol"));
  const afterRead = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const inspect = vi
    .spyOn(reader, "inspectFontSupplyIsolated")
    .mockImplementation(async (_config, supply, input, signal, journal) => {
      expect(fontLeaseId(config, defined(journal))).toBeDefined();
      expect(signal.aborted).toBe(false);
      expect(supply).toEqual(worker.supply);
      const plan = prepareFontSupply(supply, input);
      plan.checkInput(input);
      const body = response();
      const verified = plan.verify(input, body);
      await afterRead();
      return { ...verified, response: body };
    });
  const inspectArchive = vi
    .spyOn(reader, "inspectFontArchiveIsolated")
    .mockImplementation(async (_config, supply, input, signal, journal) => {
      expect(fontLeaseId(config, defined(journal))).toBeDefined();
      expect(signal.aborted).toBe(false);
      expect(supply).toEqual(worker.supply);
      expect(input).toEqual(artifact);
      const plan = prepareFontArchive(supply, input);
      plan.checkInput(input);
      const response = body();
      const verified = plan.verify(input, response);
      await afterRead();
      return { ...verified, response };
    });
  const wake = vi.spyOn(demand, "notifyWorker").mockResolvedValue(true);
  const send = (input = Buffer.from(archive ? artifact : original)) =>
    dispatchFontSupply(
      { storageRoot, workerUid, minFreeStorageBytes: 0 },
      current,
      input,
      controller.signal,
    );
  async function start(durable = false) {
    const ready = new Promise<void>((resolve) => {
      wake.mockImplementationOnce(() => {
        resolve();
        return Promise.resolve(true);
      });
    });
    const owner = durable && operation(db, api).owner;
    const permit = owner
      ? issueFontSupply(db, owner, controller.signal)
      : undefined;
    const workerAdmission =
      owner && permit
        ? fontSupplyAdmission(db, owner, permit.claimId, shutdown.signal)
        : admission;
    const result = permit
      ? dispatchApprovedFontSupply(
          { storageRoot, workerUid, minFreeStorageBytes: 0 },
          permit,
          archive ? artifact : original,
        )
      : send();
    await Promise.race([ready, result]);
    const candidate = defined(await nextFontRequest(storageRoot, uid));
    const workspace = join(storageRoot, ".zip-intake", candidate.slot, "work");
    const run = (admitted = true) =>
      processFontRequest(
        db,
        config,
        candidate,
        shutdown.signal,
        admitted ? workerAdmission : undefined,
      );
    const options = archive
      ? (defined(
          prepareFontArchive(api.supply, artifact).verify(artifact, body())
            .files[0],
        ).optionsBytes ?? Buffer.alloc(0))
      : (prepareFontSupply(api.supply, original).verify(original, response())
          .optionsBytes ?? Buffer.alloc(0));
    const envelope = (body: Buffer, recipe = options) =>
      Buffer.concat([supplyReplyPrefix(candidate.digest, body, recipe), body]);
    const reply = async (data: Buffer) => {
      const temp = join(workspace, "reply");
      await writeFile(temp, data, { mode: 0o640 });
      await rename(temp, join(workspace, "font-result"));
    };
    return {
      candidate,
      workspace,
      result,
      run,
      reply,
      envelope,
      permit,
      workerAdmission,
    };
  }
  async function clean() {
    expect(await zipIntakeWorkspaces(storageRoot)).toEqual([]);
    expect(db.raw.prepare("SELECT id FROM font_versions").all()).toEqual([]);
    expect(host).not.toHaveBeenCalled();
    expect(legacy).not.toHaveBeenCalled();
    expect(archive ? inspect : inspectArchive).not.toHaveBeenCalled();
  }
  return {
    api,
    worker,
    current,
    admission,
    clock,
    response,
    receipt,
    start,
    send,
    inspect,
    inspectArchive,
    afterRead,
    body,
    rawFrame,
    controller,
    shutdown,
    clean,
  };
}

it.each(["woff", "woff2"])(
  "returns exact %s evidence under the live Worker lease without publication",
  async (format) => {
    const f = fixture(format);
    const { workspace, result, run } = await f.start();
    const request = await readFile(join(workspace, "font-request"));
    expect(parseDispatch(request)).toMatchObject({
      kind: "font-supply-v1",
      expires: f.api.expiresAt,
    });
    for (const secret of [
      f.api.operationId,
      f.api.reviewSha256,
      f.api.claimId,
      face.postScriptName,
    ]) {
      expect(request.includes(secret)).toBe(false);
      expect((await readFile(join(workspace, "upload"))).includes(secret)).toBe(
        false,
      );
    }
    expect(await run()).toBe(true);
    const evidence = await result;
    expect(f.inspect).toHaveBeenCalledOnce();
    expect(f.admission.claim).toHaveBeenCalledWith(f.worker.claimId);
    expect(evidence).toMatchObject({
      provenance: f.api.supply,
      reviewSha256: f.api.reviewSha256,
      originalBytes: original,
      bytes: output,
      frame: Buffer.from(frame),
      receipt: Buffer.from(f.receipt),
      glyphs: [{ index: 0, count: 7, cmapSha256: cmap }],
      engines: ["lualatex", "xelatex"],
      inspection: {
        filename: "Demo.ttf",
        faces: [details],
        original: identity(original),
        output: identity(output),
        unpack: {
          format,
          tool: { name: "sfnt-unpack", version: format === "woff" ? "1" : "2" },
          options: identity(defined(evidence.optionsBytes)),
        },
      },
    });
    const expected = prepareFontSupply(f.worker.supply, original).verify(
      original,
      f.response(),
    );
    expect(evidence.optionsBytes).toEqual(expected.optionsBytes);
    if (format === "woff2")
      expect(
        JSON.parse(defined(evidence.optionsBytes).toString()),
      ).toMatchObject({
        transforms: "glyf+loca+hmtx",
        decoder: {
          name: "woff2-reader",
          snapshot: "20261224T235959Z",
          sha256: "b".repeat(64),
          libwoff1: "1.2-3",
          libbrotli1: "4.5-6",
        },
      });
    await f.clean();
  },
);

it("refuses unsupported formats, members and substituted originals", async () => {
  const f = fixture();
  for (const format of ["otc", "ttc", "ttf", "otf", "zip", "deb", "woff3"]) {
    f.current.mockReturnValue(review(format));
    await expect(f.send()).rejects.toThrow();
  }
  f.current.mockReturnValue(f.api);
  const { supply } = f.api;
  supply.entry.source.source = "debian-main";
  await expect(f.send()).rejects.toThrow();
  supply.entry.source.source = "fontsource";
  supply.member = "Demo.woff2";
  await expect(f.send()).rejects.toThrow();
  supply.member = null;
  supply.entry.license = null;
  expect(() => bindFontSupply(() => f.api)).not.toThrow();
  await expect(f.send(Buffer.alloc(original.length))).rejects.toThrow();
  expect(f.inspect).not.toHaveBeenCalled();
  await f.clean();
});

it.each([
  "no admission",
  "license",
  "review",
  "owner",
  "claim",
  "upload",
  "interrupted",
])("refuses %s before starting a supply reader", async (fault) => {
  const f = fixture();
  const { workspace, run, result } = await f.start();
  if (fault === "license")
    defined(f.worker.supply.entry.license).copyright = "Other";
  if (fault === "review") f.worker.reviewSha256 = "e".repeat(64);
  if (fault === "owner") f.worker.userId = "other";
  if (fault === "claim")
    f.worker.claimId = "01234567-1234-4abc-8abc-0123456789ac";
  if (fault === "upload")
    await writeFile(join(workspace, "upload"), "truncated");
  if (fault === "interrupted")
    await writeFile(
      join(workspace, "font-running"),
      f.response().subarray(0, -1),
      { mode: 0o640 },
    );
  expect(await run(fault !== "no admission")).toBe(true);
  await expect(result).rejects.toThrow();
  expect(f.inspect).not.toHaveBeenCalled();
  expect(f.admission.claim).not.toHaveBeenCalled();
  await f.clean();
});

it.each([
  "owner",
  "decoder",
  "recipe",
  "glyphs",
  "face",
  "output",
  "short",
  "trailing",
  "checksum",
  "oversize",
  "changed upload",
])("rejects a Worker reply with %s failure", async (fault) => {
  const f = fixture("woff2", fault === "owner" ? uid + 1 : uid);
  const { workspace, result, reply, envelope } = await f.start();
  let data = envelope(f.response());
  if (fault === "recipe") data = envelope(f.response(), Buffer.from("{}"));
  if (fault === "decoder")
    data = envelope(f.response(f.receipt.replace("20261224", "20261223")));
  if (fault === "glyphs")
    data = envelope(f.response(f.receipt.replace("7:", "0:")));
  if (fault === "face")
    data = envelope(f.response(f.receipt, frame.replace("Demo", "Other")));
  if (fault === "output") {
    const changed = Buffer.alloc(output.length);
    data = envelope(
      f.response(
        f.receipt,
        inspectionFrame("ttf", identity(changed), [details]),
        changed,
      ),
    );
  }
  if (fault === "short") data = envelope(f.response().subarray(0, -1));
  if (fault === "trailing")
    data = envelope(Buffer.concat([f.response(), Buffer.from("\n")]));
  if (fault === "checksum") data[data.indexOf(cmap)] = 97;
  if (fault === "oversize")
    data = Buffer.alloc(bindFontSupply(f.current).replyLimit + 1);
  if (fault === "changed upload")
    await writeFile(join(workspace, "upload"), "changed");
  await reply(data);
  await expect(result).rejects.toThrow();
  await f.clean();
});

for (const source of [undefined, "github-releases", "debian-main"] as const)
  it(`rejects a replayed result and a repeated claim in fresh slots (${source ?? "direct"})`, async () => {
    const f = fixture("woff2", uid, source);
    const first = await f.start();
    expect(await first.run()).toBe(true);
    await first.result;
    const next = await f.start();
    expect(next.candidate.digest).not.toBe(first.candidate.digest);
    expect(await first.run()).toBe(false);
    await next.reply(first.envelope(source ? f.body() : f.response()));
    await expect(next.result).rejects.toThrow();
    const retry = await f.start();
    expect(await retry.run()).toBe(true);
    await expect(retry.result).rejects.toThrow();
    expect(source ? f.inspectArchive : f.inspect).toHaveBeenCalledOnce();
    await f.clean();
  });

for (const [source, format] of [
  ["github-releases", "woff2"],
  ["github-releases", "otc"],
  ["debian-main", "ttf"],
  ["debian-main", "woff"],
] as const)
  it(`authenticates one ${source} member (${format}) and returns private evidence`, async () => {
    const f = fixture(format, uid, source);
    const { workspace, result, run } = await f.start();
    const request = await readFile(join(workspace, "font-request"));
    const upload = await readFile(join(workspace, "upload"));
    expect(parseDispatch(request)).toMatchObject({
      kind: "font-archive-v1",
      files: [
        {
          filename: source === "debian-main" ? "artifact.deb" : "artifact.zip",
          ...identity(artifact),
        },
      ],
      transfer: sha256Hex(upload),
    });
    const parsed = parseDispatch(request);
    const encode = (changes: object) =>
      Buffer.from(JSON.stringify({ ...parsed, ...changes }));
    for (const changes of [
      { kind: "font-supply-v1" },
      { kind: undefined },
      { member: f.api.supply.member },
      { files: [...parsed.files, ...parsed.files] },
      { files: [{ ...identity(artifact), filename: "other.zip" }] },
    ])
      expect(() => parseDispatch(encode(changes))).toThrow();
    expect(upload.subarray(upload.indexOf(10) + 1)).toEqual(artifact);
    for (const secret of [
      defined(f.api.supply.member),
      f.api.claimId,
      f.api.reviewSha256,
      f.api.supply.entry.filename,
    ]) {
      expect(request.includes(secret)).toBe(false);
      expect(upload.includes(secret)).toBe(false);
    }
    expect(await run()).toBe(true);
    const evidence = await result;
    const web = format.startsWith("woff");
    expect(evidence).toMatchObject({
      member: f.api.supply.member,
      provenance: f.api.supply,
      reviewSha256: f.api.reviewSha256,
      artifactBytes: artifact,
      originalBytes: original,
      bytes: web ? output : original,
      receipt: format === "ttf" ? null : Buffer.from(f.receipt),
      frame: Buffer.from(web ? frame : f.rawFrame),
      glyphs:
        format === "ttf" ? null : [{ index: 0, count: 7, cmapSha256: cmap }],
      engines: ["lualatex", "xelatex"],
      inspection: {
        filename: format === "otc" ? "Demo.ttc" : "Demo.ttf",
        original: identity(original),
        output: f.api.supply.output,
        faces: [details],
        unpack: web
          ? { format, options: identity(defined(evidence.optionsBytes)) }
          : null,
      },
    });
    if (!web) expect(evidence.optionsBytes).toBeNull();
    expect(f.inspectArchive).toHaveBeenCalledOnce();
    expect(f.admission.claim).toHaveBeenCalledWith(f.worker.claimId);
    await f.clean();
  });

it("consumes the archive claim even when the isolated reader fails", async () => {
  const f = fixture("ttf", uid, "debian-main");
  f.inspectArchive.mockRejectedValueOnce(new Error("Reader stopped"));
  for (let i = 0; i < 2; i++) {
    const attempt = await f.start();
    expect(await attempt.run()).toBe(true);
    await expect(attempt.result).rejects.toThrow();
  }
  expect(f.admission.claim).toHaveBeenCalledTimes(2);
  expect(f.inspectArchive).toHaveBeenCalledOnce();
  await f.clean();
});

it("requires an approved archive, exact member and three consistent identities before dispatch", async () => {
  const f = fixture("woff2", uid, "debian-main");
  await expect(f.send(Buffer.alloc(artifact.length))).rejects.toThrow();
  await expect(f.send(artifact.subarray(1))).rejects.toThrow();
  const pin = () => structuredClone(f.api);
  for (const member of [
    null,
    "other.woff2",
    "usr/share/fonts/../x.woff2",
    "usr/share/fonts/a.ttf",
  ]) {
    const value = pin();
    value.supply.member = member;
    expect(() => bindFontSupply(() => value)).toThrow();
  }
  for (const right of ["server", "unpack", "backup", "restore"] as const) {
    const value = pin();
    defined(value.supply.entry.license).rights[right] = "unknown";
    expect(() => bindFontSupply(() => value)).not.toThrow();
  }
  const unsupported = pin();
  unsupported.supply.entry.source.source = "fontsource";
  const manual = pin();
  defined(manual.supply.entry.license).basis = "declaration";
  const raw = archiveReview("ttf", "github-releases");
  raw.supply.output.size++;
  expect(() => bindFontSupply(() => manual)).not.toThrow();
  for (const value of [unsupported, raw])
    expect(() => bindFontSupply(() => value)).toThrow();
  for (const bytes of [artifact, original]) {
    const value = pin();
    value.supply.output = identity(bytes);
    expect(() => bindFontSupply(() => value)).toThrow();
  }
  await f.clean();
});

it.each(["missing", "member", "review", "rights", "outer", "interrupted"])(
  "rejects archive admission with %s mismatch before consuming the claim",
  async (fault) => {
    const f = fixture("woff2", uid, "github-releases");
    const { workspace, run, result } = await f.start();
    if (fault === "member") f.worker.supply.member = "other.woff2";
    if (fault === "review") f.worker.reviewSha256 = "b".repeat(64);
    if (fault === "rights")
      defined(f.worker.supply.entry.license).rights.modify = "allow";
    if (fault === "outer")
      f.worker.supply.entry.source.artifact.sha256 = "c".repeat(64);
    if (fault === "interrupted")
      await writeFile(join(workspace, "font-running"), f.body(), {
        mode: 0o640,
      });
    expect(await run(fault !== "missing")).toBe(true);
    await expect(result).rejects.toThrow();
    expect(f.admission.claim).not.toHaveBeenCalled();
    expect(f.inspectArchive).not.toHaveBeenCalled();
    await f.clean();
  },
);

it.each([
  "owner",
  "count",
  "name",
  "member hash",
  "member size",
  "output hash",
  "output size",
  "faces",
  "recipe",
  "trailing",
  "truncated",
  "oversize",
  "upload",
])("independently rejects a B5 reply with bad %s", async (fault) => {
  const f = fixture(
    "woff2",
    fault === "owner" ? uid + 1 : uid,
    "github-releases",
  );
  const { workspace, reply, envelope, result } = await f.start();
  const name = defined(f.api.supply.member);
  let body = f.body();
  if (fault === "count") body[0] = 2;
  if (fault === "name") body = archiveRecord(name.toUpperCase(), f.response());
  if (fault === "member hash")
    body = archiveRecord(name, f.response(), Buffer.alloc(original.length));
  if (fault === "member size") body.writeUInt32BE(original.length + 1, 3);
  if (fault === "output hash" || fault === "output size") {
    const changed = Buffer.alloc(
      output.length + Number(fault === "output size"),
    );
    body = archiveRecord(
      name,
      f.response(
        f.receipt,
        inspectionFrame("ttf", identity(changed), [details]),
        changed,
      ),
    );
  }
  if (fault === "faces")
    body = archiveRecord(
      name,
      f.response(f.receipt, frame.replace("Demo", "Other")),
    );
  if (fault === "trailing") body = Buffer.concat([body, Buffer.alloc(1)]);
  if (fault === "truncated") body = body.subarray(0, -1);
  if (fault === "upload") await writeFile(join(workspace, "upload"), artifact);
  await reply(
    fault === "oversize"
      ? Buffer.alloc(bindFontSupply(f.current).replyLimit + 1)
      : envelope(body, fault === "recipe" ? Buffer.alloc(0) : undefined),
  );
  await expect(result).rejects.toThrow();
  await f.clean();
});

for (const source of [undefined, "debian-main"] as const)
  it.each([
    "client",
    "shutdown",
    "worker revoked",
    "api revoked",
    "expired",
    "transfer",
  ])(
    `discards evidence on %s during inspection (${source ?? "direct"})`,
    async (fault) => {
      const f = fixture("woff2", uid, source);
      const { workspace, run, result } = await f.start();
      f.afterRead.mockImplementationOnce(async () => {
        if (fault === "client") f.controller.abort();
        if (fault === "shutdown") f.shutdown.abort();
        if (fault === "worker revoked")
          f.admission.current.mockReturnValue(undefined);
        if (fault === "api revoked") f.current.mockReturnValue(undefined);
        if (fault === "expired") f.clock.mockReturnValue(f.api.expiresAt);
        if (fault === "transfer")
          await writeFile(join(workspace, "upload"), "changed");
      });
      const active = run();
      const rejected = expect(result).rejects.toThrow();
      const processed = await active;
      if (!processed) f.controller.abort();
      await rejected;
      expect(f.afterRead).toHaveBeenCalledOnce();
      expect(source ? f.inspectArchive : f.inspect).toHaveBeenCalledOnce();
      if (
        fault === "worker revoked" ||
        fault === "shutdown" ||
        fault === "expired"
      )
        expect(processed).toBe(false);
      await f.clean();
    },
  );

it.each(["verified", "reader failure", "revoked", "unclaimed reply"])(
  "closes the durable inspection after %s",
  async (outcome) => {
    const f = fixture();
    const { permit, workerAdmission, result, run, reply, envelope, candidate } =
      await f.start(true);
    const issued = defined(permit);
    expect(candidate.expires).toBe(now + 30000);
    const inspect = defined(f.inspect.getMockImplementation());
    f.inspect.mockImplementationOnce(async (...args) => {
      expect(workerAdmission.current()).toEqual(issued.current());
      expect(issued.current()?.claimId).toBe(issued.claimId);
      if (outcome === "reader failure") throw new Error("reader stopped");
      const verified = await inspect(...args);
      if (outcome === "revoked") issued.revoke();
      return verified;
    });
    if (outcome === "verified") {
      expect(await run()).toBe(true);
      expect((await result).bytes).toEqual(output);
    } else {
      const rejected = expect(result).rejects.toThrow();
      if (outcome === "unclaimed reply") await reply(envelope(f.response()));
      else await run();
      await rejected;
    }
    expect(f.inspect).toHaveBeenCalledTimes(
      outcome === "unclaimed reply" ? 0 : 1,
    );
    expect(issued.current()).toBeUndefined();
    expect(workerAdmission.current()).toBeUndefined();
    expect(workerAdmission.claim(issued.claimId)).toBe(false);
    await f.clean();
  },
);

function durableFixture() {
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  const store = authority();
  const op = operation(store.db);
  const controller = new AbortController();
  const worker = new AbortController();
  const issue = (db = store.db) =>
    issueFontSupply(db, op.owner, controller.signal);
  const admit = (id: string, db = store.db) =>
    fontSupplyAdmission(db, op.owner, id, worker.signal);
  return { ...op, store, clock, controller, worker, issue, admit };
}

it("commits one inspection across contenders and a restart even without a result", () => {
  const { store, issue, admit, owner, grant } = durableFixture();
  const peer = store.open();
  try {
    const issued = issue();
    const id = issued.claimId;
    expect(() => issue(peer)).toThrow();
    expect(store.db.fonts.pendingBytes()).toBe(0);
    expect(
      store.db.raw.prepare("SELECT * FROM font_preparation_claims").all(),
    ).toEqual([]);
    const records = peer.raw.prepare("SELECT * FROM idempotency_records").all();
    expect(records).toMatchObject([
      {
        actor_type: "internal",
        actor_id: "font-supply",
        operation: "font-supply.inspect",
      },
    ]);
    const rows = JSON.stringify(records);
    for (const value of [
      id,
      grant.operationId,
      grant.selection.reviewSha256,
      face.postScriptName,
    ])
      expect(rows).not.toContain(value);
    const first = admit(id, peer);
    const second = admit(id);
    expect(first.current()?.claimId).toBe(id);
    expect(second.current()).toEqual(issued.current());
    expect(first.claim("wrong")).toBe(false);
    owner.current.mockImplementationOnce(() =>
      peer.raw.isTransaction ? grant : undefined,
    );
    expect(first.claim(id)).toBe(true);
    expect(first.claim(id)).toBe(false);
    expect(second.claim(id)).toBe(false);
    expect(second.current()).toBeUndefined();
    expect(first.current()?.claimId).toBe(id);
    expect(issued.current()?.claimId).toBe(id);
    store.restart();
    expect(admit(id).current()).toBeUndefined();
    expect(admit(id).claim(id)).toBe(false);
    expect(() => issue()).toThrow();
  } finally {
    peer.close();
  }
});

it("rejects missing approval, mismatched selection, nonpersistent and nested writes", () => {
  const { store, issue, admit, owner, grant } = durableFixture();
  const db = store.db;
  const memory = new RendererDatabase(":memory:");
  const reader = new RendererDatabase(store.path, { readonly: true });
  try {
    expect(() => issue(memory)).toThrow();
    expect(() => issue(reader)).toThrow();
    expect(() => db.transaction(() => issue())).toThrow();
    owner.approved.mockReturnValueOnce(undefined);
    expect(() => issue()).toThrow();
    owner.current.mockReturnValueOnce(undefined);
    expect(() => issue()).toThrow();
    grant.fromDocument = true;
    expect(() => issue()).toThrow();
    grant.fromDocument = false;
    grant.selection.supply.output.sha256 = sha256Hex("other");
    expect(() => issue()).toThrow();
    grant.selection.supply.output = identity(output);
    const unknown = review("woff2").claimId;
    expect(admit(unknown).claim(unknown)).toBe(false);
    const issued = issue();
    const id = issued.claimId;
    expect(admit(id, reader).claim(id)).toBe(false);
    expect(db.transaction(() => admit(id).claim(id))).toBe(false);
    expect(admit(id).claim(id)).toBe(true);
    issued.revoke();
  } finally {
    reader.close();
    memory.close();
  }
});

it.each([
  "operation",
  "owner",
  "deadline",
  "review",
  "target",
  "expiry",
  "cancel",
  "session",
  "role",
  "security version",
  "read-only",
  "lockdown",
  "continuity",
  "revocation",
  "withdrawal",
])("withdraws an outstanding inspection on %s", (change) => {
  const {
    store,
    issue,
    admit,
    grant,
    approved,
    owner,
    controller,
    sessionHash,
    timestamp,
    clock,
  } = durableFixture();
  const db = store.db;
  const issued = issue();
  const id = issued.claimId;
  const admission = admit(id);
  expect(admission.current()?.claimId).toBe(id);
  if (change === "operation") grant.operationId += "2";
  if (change === "owner") grant.userId = "other";
  if (change === "deadline") grant.deadline++;
  if (change === "review") approved.reviewSha256 = sha256Hex("replaced");
  if (change === "target") {
    approved.supply.entry.source.itemId = "other";
    grant.selection = structuredClone(approved);
  }
  if (change === "expiry") clock.mockReturnValue(grant.deadline);
  if (change === "cancel") controller.abort();
  if (change === "session")
    db.browserAuth.revokeSession(sessionHash, timestamp);
  if (change === "role") db.raw.exec("UPDATE users SET role='user'");
  if (change === "security version")
    db.users.incrementSecurityVersion("owner", timestamp);
  if (change === "read-only")
    db.settings.upsert("maintenance_mode", "read-only", "test", timestamp);
  if (change === "lockdown")
    db.settings.upsert("lockdown_generation", "new", "test", timestamp);
  if (change === "continuity")
    db.raw.exec("UPDATE fontsource_continuity SET paused=1");
  if (change === "revocation") issued.revoke();
  if (change === "withdrawal") owner.current.mockReturnValue(undefined);
  expect(admission.claim(id)).toBe(false);
  expect(issued.current()).toBeUndefined();
  expect(admission.current()).toBeUndefined();
});

it.each(["scopes", "revoked key", "disabled account", "wrong owner"])(
  "checks %s during inspection",
  (failure) => {
    const { store, issue, admit, grant, approved, timestamp } =
      durableFixture();
    const db = store.db;
    db.serviceAccounts.insert({
      id: "account",
      ownerUserId: "owner",
      name: "Service",
      clientType: "generic",
      timestamp,
    });
    db.apiKeys.insert({
      id: "key",
      serviceAccountId: "account",
      name: "Test",
      prefix: "test",
      kind: "render",
      secretHash: "hash",
      pepperId: "test",
      createdAt: timestamp,
      createdBy: "owner",
      scopes: [
        "render:create",
        "render:project:read",
        "render:fonts:read",
        "render:fonts:write",
      ],
    });
    grant.credential = {
      type: "service_account",
      id: "account",
      apiKeyId: "key",
    };
    expect(() => issue()).toThrow();
    approved.supply.entry.source.source = "github-releases";
    grant.selection = structuredClone(approved);
    const issued = issue();
    const admission = admit(issued.claimId);
    expect(admission.claim(issued.claimId)).toBe(true);
    if (failure === "scopes")
      db.raw.exec(`UPDATE api_keys SET scopes_json='["render:create"]'`);
    if (failure === "revoked key") db.apiKeys.revoke("key", timestamp);
    if (failure === "disabled account")
      db.serviceAccounts.setStatus("account", "disabled", timestamp);
    if (failure === "wrong owner") {
      db.users.insertInvitation({
        id: "other",
        role: "user",
        displayName: "Other",
        createdBy: "test",
        timestamp,
      });
      db.raw.exec(
        "UPDATE service_accounts SET owner_user_id='other' WHERE id='account'",
      );
    }
    expect(admission.current()).toBeUndefined();
    expect(issued.current()).toBeUndefined();
    expect(() => issued.complete()).toThrow();
  },
);

it("fences missing and pending restored receipts and never recreates a cleaned claim", () => {
  const { store, grant, issue, admit, clock, timestamp } = durableFixture();
  const db = store.db;
  const old = store.path + ".old";
  const pending = store.path + ".pending";
  db.raw.prepare("VACUUM INTO ?").run(old);
  const issued = issue();
  const id = issued.claimId;
  db.raw.prepare("VACUUM INTO ?").run(pending);
  expect(admit(id).claim(id)).toBe(true);
  for (const path of [old, pending]) {
    const restored = new RendererDatabase(path);
    try {
      expect(admit(id, restored).claim(id)).toBe(false);
      restored.settings.upsert(
        "lockdown_generation",
        "stop_new",
        "host-restore",
        timestamp,
      );
      expect(() => issue(restored)).toThrow();
      expect(admit(id, restored).claim(id)).toBe(false);
    } finally {
      restored.close();
    }
  }
  const later = now + 2 * 86400000;
  clock.mockReturnValue(later);
  expect(
    db.security.deleteExpiredIdempotency(new Date(later).toISOString(), 10),
  ).toBe(1);
  expect(() => issue()).toThrow();
  clock.mockReturnValue(grant.deadline - 1);
  expect(admit(id).claim(id)).toBe(false);
  issued.revoke();
});

it.each(["github-releases", "debian-main"] as const)(
  "consumes the durable approval for one reviewed %s member",
  async (source) => {
    const f = fixture("woff2", uid, source);
    const { permit, workerAdmission, result, run } = await f.start(true);
    const issued = defined(permit);
    expect(await run()).toBe(true);
    expect((await result).bytes).toEqual(output);
    expect(f.inspectArchive).toHaveBeenCalledOnce();
    expect(workerAdmission.claim(issued.claimId)).toBe(false);
    expect(issued.current()).toBeUndefined();
    await f.clean();
  },
);

it("binds a direct OTC receipt without permitting an unpacked substitute", async () => {
  const f = fixture("otc");
  const plan = prepareFontSupply(f.api.supply, original);
  expect(() =>
    plan.verify(original, f.response(f.receipt, f.rawFrame, output)),
  ).toThrow();
  const { result, run } = await f.start();
  expect(await run()).toBe(true);
  expect(await result).toMatchObject({
    bytes: original,
    originalBytes: original,
    optionsBytes: null,
    inspection: {
      filename: "Demo.ttc",
      originalFilename: "Demo.otc",
      unpack: null,
      output: identity(original),
    },
  });
  await f.clean();
});
