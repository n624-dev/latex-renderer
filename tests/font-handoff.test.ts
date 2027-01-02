import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import {
  chmod,
  cp,
  link,
  readFile,
  rename,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import {
  FontUpdates,
  RendererDatabase,
  openStorageDirectory,
  reconcileFontUpdate,
  withFontUpdateOwner,
} from "@latex-renderer/database";
import { withBufferedIntake } from "@latex-renderer/zip-validation";
import { dispatchFontSwitch } from "../packages/renderer-core/src/font-dispatch.js";
import { unpackedRegistration } from "./helpers/font-evidence.js";
import {
  AppError,
  DEFAULT_RESOURCE_LIMITS,
  sha256Hex,
} from "@latex-renderer/shared";
import { fontUploadTimeoutMs } from "../packages/contracts/src/font-upload.js";
import { fontInspectionSchema } from "../packages/contracts/src/font-supply.js";
import {
  fontSwitchHeader,
  parseDispatch,
  openFontWorkspace,
  type FontSwitchSelection,
  replyLimit,
} from "../packages/database/src/font-handoff.js";
import { RendererFontStore } from "../packages/renderer-core/src/font-store.js";
import { packHeader } from "../packages/renderer-core/src/font-pack.js";
import * as parser from "../packages/renderer-core/src/font-parser.js";
import * as demand from "../deploy/scripts/worker-demand.mjs";
import { acquireMutationLockOnHandle } from "../deploy/scripts/mutation-lock.mjs";
import type { WorkerConfig } from "../apps/renderer-worker/src/config.js";
import * as reader from "../apps/renderer-worker/src/font-inspection.js";
import * as recovery from "../apps/renderer-worker/src/font-recovery.js";
import {
  nextFontRequest,
  processFontRequest,
} from "../apps/renderer-worker/src/font-intake.js";
import { zipIntakeWorkspaces } from "./fixtures/zip-intake.js";
import { defined } from "./helpers/assert-defined.js";
import { fontDeclaration } from "./helpers/fonts.js";

import { dispatchServerIcon } from "../packages/renderer-core/src/server-icon.js";
const { fontLeaseId, recoverFontLease, withFontLease } = recovery;
const uid = defined(process.geteuid?.());
const content = Buffer.from("opaque test payload");
const blob = { sha256: sha256Hex(content), size: content.length };
const faces = [
  {
    index: 0,
    family: "Proof",
    style: "Regular",
    postScriptName: "Proof-Regular",
    version: "1",
    weight: 400,
    width: 5,
    slant: "upright",
    variable: false,
    colorTables: [],
    math: false,
    verticalMetrics: false,
    fsType: 0,
    outlines: "truetype",
  },
];
const frame = JSON.stringify({
  format: "ttf",
  size: blob.size,
  sha256: blob.sha256,
  faceCount: 1,
  faces,
});
const inspected = {
  bytes: content,
  engines: ["lualatex", "xelatex"] as ("lualatex" | "xelatex")[],
  inspection: fontInspectionSchema.parse({
    filename: fontDeclaration.filename,
    original: blob,
    output: blob,
    faces,
    unpack: null,
  }),
};
function inspectAs(report: typeof inspected) {
  return (_config: unknown, filename: string) =>
    Promise.resolve({
      ...report,
      inspection: { ...report.inspection, filename },
    });
}
// Different declarations of the same bytes must agree on the inspected faces.
const files = ["Regular.ttf", "Copy.ttf"].map((filename, index) => ({
  ...fontDeclaration,
  filename,
  version: String(index + 1),
  ...blob,
}));
const pack = Buffer.concat([packHeader(files), content, content]);
const manual = Buffer.concat([
  Buffer.from(JSON.stringify(fontDeclaration) + "\n"),
  content,
]);

function gate<T = void>() {
  let open!: (value: T) => void;
  const wait = new Promise<T>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function fixture(workerUid = uid) {
  const root = mkdtempSync(join(tmpdir(), "font-dispatch-"));
  const storage = join(root, "storage");
  const databasePath = join(root, "db");
  const db = new RendererDatabase(databasePath);
  const abort = new AbortController();
  onTestFinished(() => {
    abort.abort();
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  db.migrate();
  db.users.insertInvitation({
    id: "owner",
    role: "admin",
    displayName: "Owner",
    createdBy: "test",
    timestamp: new Date().toISOString(),
  });
  vi.stubEnv("RENDERER_RUNTIME_MODE", "classic");
  vi.stubEnv("WORKER_IDLE_ENABLED", "true");
  const wake = vi.spyOn(demand, "notifyWorker").mockResolvedValue(true);
  const host = vi.spyOn(parser, "inspectFont").mockImplementation(() => {
    throw new Error("Host parser invoked");
  });
  const inspect = vi
    .spyOn(reader, "inspectFontIsolated")
    .mockImplementation(inspectAs(inspected));
  const config: WorkerConfig = {
    ...DEFAULT_RESOURCE_LIMITS,
    databasePath,
    storageRoot: storage,
    fontInspection: { apiUid: uid },
    image: "sha256:" + "a".repeat(64),
    workerId: "worker",
    seccompProfile: resolve("deploy/security/seccomp.json"),
    apparmorProfile: undefined,
    maxOutputBytes: 1024,
    maxOutputFileCount: 10,
    maxOutputDirectoryCount: 10,
    maxLogBytes: 1024,
    maxSvgObjects: 10,
    maxSvgBytes: 1024,
    maxSvgTotalBytes: 1024,
    svgConversionTimeoutSeconds: 1,
    containerUid: 10000,
    containerGid: 10000,
    jobTimeoutMs: 60000,
  };
  const store = new RendererFontStore(db, storage, 2 ** 24, 0, undefined, {
    workerUid,
  });
  const request = (bytes: Buffer) =>
    new Request("http://localhost/fonts", {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body: Uint8Array.from(bytes),
      signal: abort.signal,
    });
  async function start(
    mode: "upload" | "pack" | "direct" = "upload",
    authorize?: () => void,
  ) {
    const ready = gate();
    wake.mockImplementationOnce(() => {
      ready.open();
      return Promise.resolve(false);
    });
    const result =
      mode === "pack"
        ? store.importPack("owner", request(pack), authorize)
        : mode === "direct"
          ? store.upload("owner", fontDeclaration, content)
          : store.uploadStream("owner", request(manual), authorize);
    await Promise.race([
      ready.wait,
      result.then(() => {
        throw new Error("Unexpected publication");
      }),
    ]);
    const candidate = defined(await nextFontRequest(storage, uid));
    const workspace = join(storage, ".zip-intake", candidate.slot, "work");
    const run = (signal = new AbortController().signal) =>
      processFontRequest(db, config, candidate, signal);
    return { candidate, workspace, result, run };
  }
  return {
    start,
    db,
    storage,
    store,
    config,
    host,
    inspect,
    abort,
    request,
    wake,
  };
}

it("uses the locked intake for icons without enabling font uploads", async () => {
  const f = fixture();
  delete f.config.fontInspection;
  f.config.iconApiUid = uid;
  const ready = gate();
  f.wake.mockImplementationOnce(() => {
    ready.open();
    return Promise.resolve(true);
  });
  const inspect = vi
    .spyOn(reader, "inspectServerIcon")
    .mockResolvedValue(Buffer.alloc(3 * (32 ** 2 + 180 ** 2)));
  const result = dispatchServerIcon(
    f.storage,
    "owner",
    uid,
    0,
    content,
    f.abort.signal,
  );
  await Promise.race([ready.wait, result]);
  const candidate = defined(await nextFontRequest(f.storage, uid, true));
  expect(
    await processFontRequest(f.db, f.config, candidate, f.abort.signal),
  ).toBe(true);
  expect((await result).touch).toMatch(/^iVBOR/);
  expect(inspect.mock.calls[0]?.[1]).toEqual(content);
  expect(f.inspect).not.toHaveBeenCalled();
  expect(
    existsSync(join(f.storage, ".zip-intake", candidate.slot, "work")),
  ).toBe(false);
});

it("does not fall back to host parsing when the service identity is missing", async () => {
  const f = fixture(0);
  await expect(
    f.store.upload("owner", fontDeclaration, content),
  ).rejects.toMatchObject({ code: "FONT_UNAVAILABLE" });
  expect(f.host).not.toHaveBeenCalled();
  expect(f.inspect).not.toHaveBeenCalled();
  expect(f.db.jobs.storageUsageForUser("owner")).toBe(0);
});

it("stores verified optional face fields separately from the user's declaration", async () => {
  const f = fixture();
  const report = {
    ...inspected,
    inspection: structuredClone(inspected.inspection),
  };
  const metadata = {
    version: "",
    licenseName: "Example License",
    licenseText: "Terms\n",
    fsType: 514,
  };
  Object.assign(defined(report.inspection.faces[0]), metadata);
  f.inspect.mockResolvedValueOnce(report);
  const { run, result } = await f.start();
  expect(await run()).toBe(true);
  const font = await result;
  if ("fontIds" in font) throw new Error("Unexpected pack");
  expect(f.store.inspect("owner", font.id)).toMatchObject({
    ...fontDeclaration,
    faces: [metadata],
  });
  expect(f.host).not.toHaveBeenCalled();
  expect(f.db.fonts.rights("owner", font.id).record).toBeNull();
});

it.each(["upload", "direct", "pack"] as const)(
  "publishes %s from verified frames only and preserves declarations and charges",
  async (mode) => {
    const f = fixture();
    const { run, result, workspace } = await f.start(mode);
    expect(f.wake).toHaveBeenCalledWith();
    expect(await nextFontRequest(f.storage, uid + 1)).toBeUndefined();
    expect(await run()).toBe(true);
    const response = await result;
    const count = mode === "pack" ? 2 : 1;
    expect(f.inspect).toHaveBeenCalledTimes(count);
    expect(f.host).not.toHaveBeenCalled();
    expect(existsSync(workspace)).toBe(false);
    const ids = "fontIds" in response ? response.fontIds : [response.id];
    expect(new Set(ids).size).toBe(count);
    for (const [index, id] of ids.entries()) {
      expect(f.store.inspect("owner", id)).toMatchObject({
        ...(mode === "pack" ? defined(files[index]) : fontDeclaration),
        ...blob,
        scope: "private",
        origin: mode === "pack" ? "offline-pack" : "manual",
        faces,
      });
      expect(f.db.fonts.rights("owner", id).record).toBeNull();
    }
    expect(f.db.jobs.storageUsageForUser("owner")).toBeGreaterThan(
      content.length * count,
    );
    expect(readdirSync(join(f.storage, "fonts"))).toEqual([blob.sha256]);
    if (mode === "pack") {
      const exported = await f.store.exportPack("owner", ids);
      expect(Buffer.from(await exported.arrayBuffer())).toEqual(pack);
    }
  },
);

it("keeps the same nonzero fsType on both registrations of one original", async () => {
  const f = fixture();
  const report = {
    ...inspected,
    inspection: structuredClone(inspected.inspection),
  };
  defined(report.inspection.faces[0]).fsType = 2;
  f.inspect.mockImplementation(inspectAs(report));
  const { run, result } = await f.start("pack");
  expect(await run()).toBe(true);
  const response = await result;
  if (!("fontIds" in response)) throw new Error("Missing registrations");
  expect(response.fontIds).toHaveLength(2);
  for (const id of response.fontIds)
    expect(f.store.inspect("owner", id).faces[0]?.fsType).toBe(2);
  expect(f.host).not.toHaveBeenCalled();
});

it.each([
  "wrong owner",
  "digest",
  "face",
  "different restriction",
  "invalid restriction",
  "trailing",
  "oversize",
  "link",
  "writable",
  "swap",
  "symlink",
])(
  "rejects %s without consulting the host or reserving the first pack member",
  async (fault) => {
    const f = fixture(fault === "wrong owner" ? uid + 1 : uid);
    const { candidate, workspace, result, run } = await f.start("pack");
    const path = join(workspace, "font-result");
    const upload = join(workspace, "upload");
    if (fault === "swap" || fault === "symlink") {
      await unlink(upload);
      if (fault === "swap")
        await writeFile(upload, Buffer.alloc(pack.length), { mode: 0o640 });
      else await symlink("font-request", upload);
      await run();
      expect(f.inspect).not.toHaveBeenCalled();
    } else {
      const digest = fault === "digest" ? "0".repeat(64) : candidate.digest;
      let last = frame;
      if (fault === "face")
        last = frame.replace("Proof-Regular", "Other-Regular");
      if (fault === "different restriction")
        last = frame.replace('"fsType":0', '"fsType":2');
      if (fault === "invalid restriction")
        last = frame.replace('"fsType":0', '"fsType":65536');
      const data =
        digest +
        "\n" +
        frame +
        "\n" +
        last +
        "\n" +
        (fault === "trailing" ? "x" : "");
      const temp = join(workspace, "reply");
      await writeFile(
        temp,
        fault === "oversize" ? Buffer.alloc(replyLimit(2) + 1) : data,
        { mode: 0o640 },
      );
      if (fault === "writable") await chmod(temp, 0o660);
      if (fault === "link") await link(temp, path);
      else await rename(temp, path);
    }
    await expect(result).rejects.toMatchObject({ code: "FONT_UNAVAILABLE" });
    expect(f.host).not.toHaveBeenCalled();
    expect(f.db.raw.prepare("SELECT id FROM font_versions").all()).toEqual([]);
    expect(await zipIntakeWorkspaces(f.storage)).toEqual([]);
  },
);

it("rejects the entire transfer on a hostile second member", async () => {
  const f = fixture();
  f.inspect
    .mockResolvedValueOnce(inspected)
    .mockRejectedValueOnce(new AppError("INVALID_FONT", "internal", 400));
  const { run, result } = await f.start("pack");
  await run();
  await expect(result).rejects.toMatchObject({
    code: "INVALID_FONT",
    message: "Invalid or unsupported font",
  });
  expect(f.db.fonts.pendingBytes()).toBe(0);
  expect(f.store.list("owner")).toEqual([]);
});

it("fences the Worker, propagates client cancellation and reclaims a reused slot", async () => {
  const f = fixture();
  const entered = gate();
  f.inspect.mockImplementationOnce((_config, _name, _data, signal) => {
    entered.open();
    return new Promise<never>((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(new Error("stopped")), {
        once: true,
      });
    });
  });
  const { run, result, candidate } = await f.start();
  const active = run();
  await entered.wait;
  expect(await run()).toBe(false);
  f.abort.abort();
  await expect(result).rejects.toMatchObject({ name: "AbortError" });
  expect(await active).toBe(false);
  expect(f.inspect).toHaveBeenCalledOnce();
  expect(await zipIntakeWorkspaces(f.storage)).toEqual([]);
  const other = await f.start("direct");
  expect(other.candidate.slot).toBe(candidate.slot);
  expect(other.candidate.digest).not.toBe(candidate.digest);
  expect(await run()).toBe(false);
  await other.run();
  await expect(other.result).resolves.toMatchObject(blob);
});

it.each(["role", "authorization", "quota"])(
  "rechecks %s before publication",
  async (fault) => {
    const f = fixture();
    const authorize = () => {
      if (f.db.fonts.pendingBytes() > 0 && fault === "authorization")
        throw new AppError("FORBIDDEN", "revoked", 403);
      if (f.db.fonts.pendingBytes() > 0 && fault === "quota")
        f.db.settings.upsert(
          "max_user_storage_bytes",
          1,
          "test",
          new Date().toISOString(),
        );
    };
    const { run, result } = await f.start("pack", authorize);
    if (fault === "role") f.db.raw.exec("UPDATE users SET role='user'");
    else await run();
    await expect(result).rejects.toMatchObject({
      code: fault === "quota" ? "USER_STORAGE_QUOTA" : "FORBIDDEN",
    });
    expect(f.db.fonts.pendingBytes()).toBe(0);
    expect(f.store.list("owner")).toEqual([]);
    expect(await zipIntakeWorkspaces(f.storage)).toEqual([]);
  },
);

it("bounds hostile requests, member count, aggregate size and expiry before any Docker work", () => {
  const request = {
    attempt: randomUUID(),
    expires: Date.now() + 10000,
    transfer: sha256Hex(pack),
    files: [{ ...blob, filename: "A.ttf" }],
  };
  const encode = (changes: object) =>
    Buffer.from(JSON.stringify({ ...request, ...changes }));
  expect(parseDispatch(encode({}))).toEqual(request);
  for (const change of [
    { attempt: "../bogus" },
    { path: "upload" },
    { verifyPack: true },
    { pins: [] },
    { expires: Date.now() - 1 },
    { expires: Date.now() + fontUploadTimeoutMs * 2 },
    { files: Array(17).fill(request.files[0]) },
    {
      files: ["A.ttf", "B.ttf"].map((filename) => ({
        ...blob,
        filename,
        size: 20 * 1024 ** 2,
      })),
    },
    { files: [{ ...blob, filename: "../A.ttf" }] },
  ])
    expect(() => parseDispatch(encode(change))).toThrow();
  expect(() =>
    parseDispatch(Buffer.concat([encode({}), Buffer.from("\n")])),
  ).toThrow();
});

it("recovers a durable create receipt only after the lease drops and removal is verified", async () => {
  const f = fixture();
  const { result } = await f.start();
  const attempt = randomUUID();
  const path = join(f.storage, ".font-inspection");
  const recover = vi
    .spyOn(reader, "recoverFontContainer")
    .mockRejectedValueOnce(new Error("busy"))
    .mockResolvedValue(undefined);
  await expect(
    withFontLease(f.config, async (lease) => {
      await lease.record(attempt);
      await expect(recoverFontLease(f.config)).rejects.toMatchObject({
        code: "MUTATION_LOCK_BUSY",
      });
      expect(recover).not.toHaveBeenCalled();
      throw new Error("interrupted");
    }),
  ).rejects.toThrow("interrupted");
  await expect(recoverFontLease(f.config)).rejects.toThrow("busy");
  expect(await readFile(path, "utf8")).toBe(attempt);
  await recoverFontLease(f.config);
  expect(recover).toHaveBeenCalledWith(f.config, attempt);
  expect(existsSync(path)).toBe(false);
  f.abort.abort();
  await expect(result).rejects.toMatchObject({ name: "AbortError" });
});

it("does not trust an interrupted pending reply or run its attempt twice", async () => {
  const f = fixture();
  const { result, workspace, candidate, run } = await f.start();
  await writeFile(
    join(workspace, "font-running"),
    candidate.digest + "\n" + frame + "\n",
    { mode: 0o640 },
  );
  await run();
  await expect(result).rejects.toMatchObject({ code: "FONT_UNAVAILABLE" });
  expect(f.inspect).not.toHaveBeenCalled();
  expect(await zipIntakeWorkspaces(f.storage)).toEqual([]);
});

it("drops demand for an unlocked request left after an API crash", async () => {
  const f = fixture();
  const { result, workspace, run } = await f.start();
  const path = join(workspace, "font-request");
  const saved = await readFile(path);
  await unlink(path);
  await writeFile(path, saved, { mode: 0o640 });
  expect(await nextFontRequest(f.storage, uid)).toBeUndefined();
  expect(await run()).toBe(false);
  expect(f.inspect).not.toHaveBeenCalled();
  f.abort.abort();
  await expect(result).rejects.toMatchObject({ name: "AbortError" });
});

it("ends a whole upload at the original deadline without accepting a late reply", async () => {
  const f = fixture();
  const { result, run } = await f.start();
  const later = Date.now() + fontUploadTimeoutMs + 1;
  vi.spyOn(Date, "now").mockReturnValue(later);
  expect(await run()).toBe(false);
  await expect(result).rejects.toMatchObject({ code: "FONT_UNAVAILABLE" });
  expect(f.inspect).not.toHaveBeenCalled();
  expect(await zipIntakeWorkspaces(f.storage)).toEqual([]);
});

it("rejects duplicate final filenames before waking the Worker even for different versions", async () => {
  const f = fixture();
  const duplicate = files.map((file, index) => ({
    ...file,
    filename: index ? "regular.ttf" : "Regular.ttf",
  }));
  const upload = Buffer.concat([packHeader(duplicate), content, content]);
  await expect(
    f.store.importPack("owner", f.request(upload)),
  ).rejects.toMatchObject({ code: "FONT_FILENAME_CONFLICT" });
  expect(f.wake).not.toHaveBeenCalled();
  expect(f.db.fonts.pendingBytes()).toBe(0);
  expect(f.store.list("owner")).toEqual([]);
});

it("rejects invalid framing and manifest digests before dispatch", async () => {
  const f = fixture();
  const corrupted = Buffer.from(pack);
  corrupted[corrupted.length - 1] = 0;
  for (const data of [
    corrupted,
    pack.subarray(0, pack.length - 1),
    Buffer.concat([pack, content]),
  ])
    await expect(
      f.store.importPack("owner", f.request(data)),
    ).rejects.toMatchObject({ code: "FONT_DECLARATION" });
  expect(f.wake).not.toHaveBeenCalled();
  expect(f.host).not.toHaveBeenCalled();
});

it("cancels a running reader on shutdown and refuses a late success", async () => {
  const f = fixture();
  const shutdown = new AbortController();
  f.inspect.mockImplementationOnce((_config, _name, _bytes, signal) => {
    shutdown.abort();
    expect(signal.aborted).toBe(true);
    return Promise.resolve(inspected);
  });
  const { result, run, workspace } = await f.start();
  expect(await run(shutdown.signal)).toBe(false);
  expect(existsSync(join(workspace, "font-result"))).toBe(false);
  f.abort.abort();
  await expect(result).rejects.toMatchObject({ name: "AbortError" });
  expect(f.db.fonts.pendingBytes()).toBe(0);
});

async function setupRuntime({
  storage,
  config,
  db,
}: ReturnType<typeof fixture>) {
  const state = join(storage, "state.json");
  config.imageManagerStatePath = state;
  config.rendererEnvironmentFile = join(storage, "renderer.env");
  config.runtimeActivationJournal = join(storage, "activating");
  await writeFile(
    state,
    JSON.stringify({ current: { runtimeImageId: config.image } }),
  );
  await writeFile(
    config.rendererEnvironmentFile,
    "RENDERER_IMAGE=" + config.image,
  );
  const heartbeat = (workerId: string) => {
    const at = new Date().toISOString();
    db.settings.upsert(
      "worker_heartbeat",
      { workerId, at, stopping: false },
      workerId,
      at,
    );
  };
  heartbeat(config.workerId);
  return { state, heartbeat };
}

// Keep the admission share and the B3 request lock independently releasable.
// A lost owner leaves the committed operation for the Worker or reconciliation.
async function stageForWorker(
  { db, storage }: ReturnType<typeof fixture>,
  targetId: number,
  request: Omit<Parameters<FontUpdates["start"]>[2], "id">,
  reviewSha256: string,
  stage: (id: string) => Promise<string[]>,
) {
  const updates = new FontUpdates(db.raw);
  const revision = updates.target(targetId).revision;
  const ready = gate<{ id: string; ids: string[] }>();
  const stop = gate();
  const lost = new Error("owner stopped");
  const owner = withFontUpdateOwner(
    db,
    storage,
    {
      targetId,
      revision,
      ownerId: "owner",
      securityVersion: 1,
      type: "apply",
      pin: request.pin,
      reviewSha256,
    },
    (id, at, _grantId, directoryId) => {
      updates.start(targetId, revision, { ...request, id, directoryId }, at);
      return id;
    },
    async (id) => {
      ready.open({ id, ids: await stage(id) });
      await stop.wait;
      throw lost;
    },
  ).catch((error: unknown) => {
    if (error !== lost) throw error;
  });
  const prepared = await Promise.race([ready.wait, owner]);
  if (!prepared) throw new Error("Owner stopped before staging");
  const stopOwner = () => {
    stop.open();
    return owner;
  };
  onTestFinished(stopOwner);
  return { ...prepared, stopOwner };
}

it.each([
  "success",
  "runtime",
  "heartbeat",
  "authorization",
  "commit authorization",
  "owner lost",
  "lost reply",
  "late",
  "unbound",
  "busy",
  "directory replaced",
  "denied",
  "shutdown",
  "cache",
  "partial",
  "wrong face",
  "duplicate name",
  "missing name",
  "selection",
  "transfer",
  "expired",
  "xe single",
  "unsupported",
  "unknown engine",
  "restart",
  "unlocked",
  "no admission",
])(
  "holds a single B16 claim through the B3 handoff and switch (%s)",
  async (fault) => {
    const f = fixture();
    const { config, db, storage, store } = f;
    const updates = new FontUpdates(db.raw);
    const target = updates.create("owner", "google-fonts", "sample");
    updates.configure(target, 0, {
      enabled: true,
      normal: false,
      security: false,
      pin: null,
    });
    const { record, contents } = unpackedRegistration("owner");
    const source = defined(record.source);
    const inspection = fontInspectionSchema.parse({
      original: record.original,
      output: record.output,
      unpack: record.unpack,
      filename: fault === "xe single" ? "Regular.ttf" : "Pair.ttc",
      faces:
        fault === "xe single"
          ? faces
          : [
              ...faces,
              {
                ...faces[0],
                index: 1,
                family: "Other",
                postScriptName: "Other-Regular",
              },
            ],
    });
    const stage = (id: string) =>
      store.stageUpdate(
        "owner",
        id,
        [{ inspection, version: "1", license: record.license, source }],
        (hash) =>
          Buffer.from(
            defined(contents.find((value) => sha256Hex(value) === hash)),
          ),
        f.abort.signal,
        () => true,
      );
    const request = { priority: "normal", type: "apply", pin: source } as const;
    const unbound = async () => {
      const id = "updop_load";
      updates.start(target, 1, { ...request, id });
      return { id, ids: await stage(id), stopOwner: async () => {} };
    };
    const {
      id,
      ids: [font],
      stopOwner,
    } = fault === "unbound"
      ? await unbound()
      : await stageForWorker(
          f,
          target,
          request,
          sha256Hex(JSON.stringify(record)),
          stage,
        );
    const worker = new RendererDatabase(config.databasePath);
    onTestFinished(() => worker.close());
    const review = vi.fn(() => "denied" as const);
    const reconcile = () => reconcileFontUpdate(db, storage, review, id);
    const overlap = ["success", "lost reply", "owner lost"].includes(fault);
    if (!overlap) await stopOwner();
    if (fault === "duplicate name" || fault === "missing name") {
      // Simulate damaged stored metadata after the normal staging checks.
      db.raw.exec("DROP TRIGGER immutable_font_version");
      db.raw.prepare("UPDATE font_versions SET faces_json=? WHERE id=?").run(
        JSON.stringify([
          inspection.faces[0],
          {
            ...inspection.faces[1],
            postScriptName:
              fault === "duplicate name"
                ? defined(inspection.faces[0]).postScriptName
                : undefined,
          },
        ]),
        defined(font),
      );
    }
    const selection: FontSwitchSelection = {
      owner: "owner",
      id,
      revision: updates.target(target).revision,
      expectedActive: null,
      action: "activate",
      fontId: defined(font),
      scope: "private",
      // Pair.ttc stays unsupported even though the contract admits XeLaTeX.
      engine:
        fault === "unknown engine"
          ? "pdflatex"
          : ["unsupported", "xe single"].includes(fault)
            ? "xelatex"
            : "lualatex",
      runtimeDigest: config.image,
    };
    const { state, heartbeat } = await setupRuntime(f);
    const shutdown = new AbortController();
    let authorized = fault !== "denied";
    let loaded = false;
    if (fault === "lost reply" || fault === "commit authorization") {
      const exec = worker.raw.exec.bind(worker.raw);
      vi.spyOn(worker.raw, "exec").mockImplementation((sql) => {
        exec(sql);
        if (!loaded) return;
        if (sql === "BEGIN IMMEDIATE" && fault === "commit authorization")
          authorized = false;
        if (
          sql === "COMMIT" &&
          fault === "lost reply" &&
          updates.history(target)[0]?.status === "succeeded"
        )
          shutdown.abort();
      });
    }
    const joined = gate();
    const resume = gate();
    let transfer = "";
    let held: Parameters<typeof fontLeaseId>[1] | undefined;
    const load = vi
      .spyOn(reader, "loadFontIsolated")
      .mockImplementation(
        async (settings, name, bytes, signal, lease, challenge, engine) => {
          expect(engine).toBe(selection.engine);
          held = lease;
          expect(settings).toBe(config);
          expect(fontLeaseId(config, lease)).toBeDefined();
          expect(name).toBe(inspection.filename);
          expect(bytes.toString()).toBe("output");
          const cache = Buffer.from("opaque cache");
          expect(await challenge(cache)).toHaveLength(32);
          expect(store.list("owner")).toEqual([]);
          expect(signal.aborted).toBe(false);
          if (overlap) {
            joined.open();
            await resume.wait;
          }
          if (fault === "directory replaced") {
            const original = join(storage, "fonts");
            const moved = join(storage, "moved");
            await rename(original, moved);
            await cp(moved, original, { recursive: true });
          }
          if (fault === "runtime") await writeFile(state, "{}");
          if (fault === "heartbeat") heartbeat("replacement");
          if (fault === "authorization") authorized = false;
          if (fault === "shutdown") shutdown.abort();
          if (fault === "cache") cache.fill(0);
          if (fault === "transfer") await writeFile(transfer, "changed");
          if (fault === "expired")
            vi.spyOn(Date, "now").mockReturnValue(Date.now() + 130_000);
          if (fault === "unlocked") f.abort.abort();
          if (fault === "partial") inspection.faces.pop();
          if (fault === "wrong face")
            defined(inspection.faces[1]).postScriptName = "Substitute";
          loaded = true;
          return { inspection, engines: inspected.engines };
        },
      );
    const ready = gate();
    f.wake.mockImplementationOnce(() => {
      ready.open();
      return Promise.resolve(true);
    });
    await withBufferedIntake(
      storage,
      "owner",
      { bytes: 1024 * 1024, inodes: 4 },
      async (workspace) => {
        transfer = join(workspace, "upload");
        const directory = await openFontWorkspace(
          storage,
          basename(dirname(workspace)),
          uid,
        );
        try {
          const reply = dispatchFontSwitch(
            directory,
            uid,
            selection,
            inspection.filename,
            Buffer.from("output"),
            f.abort.signal,
            () => {},
          );
          const result = reply.then(
            () => true,
            () => false,
          );
          await Promise.race([ready.wait, result]);
          const candidate = defined(await nextFontRequest(storage, uid));
          if (fault === "restart")
            await writeFile(join(workspace, "font-running"), "partial", {
              mode: 0o640,
            });
          if (fault === "selection") selection.revision++;
          if (fault === "late")
            expect(await reconcile()).toEqual({ status: "cancelled", id });
          const exclusive =
            fault === "busy"
              ? await acquireMutationLockOnHandle(
                  await openStorageDirectory(storage, ["fonts"]),
                )
              : undefined;
          // Observe cleanup after the real storage lease has dropped, on
          // both the normal and the exceptional path out of the attempt.
          const cleanup = vi.fn();
          if (overlap) {
            const run = recovery.withFontLease;
            vi.spyOn(recovery, "withFontLease").mockImplementation(
              async (...args) => {
                try {
                  await run(...args);
                } finally {
                  cleanup(
                    await reconcile(),
                    existsSync(join(workspace, "font-result")),
                  );
                }
              },
            );
          }
          const check = vi.fn(() => authorized);
          const processing = processFontRequest(
            worker,
            config,
            candidate,
            shutdown.signal,
            fault === "no admission"
              ? undefined
              : { selection, authorized: check },
          );
          let processed: boolean;
          try {
            if (overlap) {
              await Promise.race([joined.wait, processing]);
              await stopOwner();
              if (fault === "owner lost") {
                f.abort.abort();
                expect(await result).toBe(false);
              }
              expect(await reconcile()).toEqual({ status: "busy" });
              expect(updates.history(target)[0]).toMatchObject({
                id,
                status: "running",
              });
              expect(store.list("owner")).toEqual([]);
              expect(review).not.toHaveBeenCalled();
            }
          } finally {
            resume.open();
            processed = await processing.finally(() => exclusive?.release());
          }
          if (overlap) {
            expect(cleanup).toHaveBeenCalledWith(
              { status: "busy" },
              fault === "success",
            );
            expect(review).not.toHaveBeenCalled();
            expect(processed).toBe(fault === "success");
            expect(await reconcile()).toEqual({
              status: fault === "owner lost" ? "cancelled" : "completed",
              id,
            });
          }
          if (["unbound", "late", "busy", "denied"].includes(fault)) {
            expect(processed).toBe(false);
            expect(check).toHaveBeenCalledTimes(fault === "denied" ? 1 : 0);
            expect(existsSync(join(workspace, "font-running"))).toBe(false);
            expect(existsSync(join(workspace, "font-result"))).toBe(false);
          }
          if (!processed) f.abort.abort();
          expect(await result).toBe(
            fault === "success" || fault === "xe single",
          );
        } finally {
          await directory.close();
        }
      },
    );
    expect(store.list("owner").map((row) => row.id)).toEqual(
      ["success", "xe single", "lost reply"].includes(fault) ? [font] : [],
    );
    expect(load).toHaveBeenCalledTimes(
      [
        "selection",
        "unbound",
        "late",
        "busy",
        "denied",
        "unsupported",
        "unknown engine",
        "restart",
        "no admission",
        "duplicate name",
        "missing name",
      ].includes(fault)
        ? 0
        : 1,
    );
    if (held) expect(fontLeaseId(config, held)).toBeUndefined();
    if (fault === "commit authorization") {
      expect(authorized).toBe(false);
      expect(await reconcile()).toEqual({ status: "cancelled", id });
    }
    if (fault === "busy" || fault === "denied")
      expect(await reconcile()).toEqual({ status: "cancelled", id });
    if (fault === "directory replaced") {
      // The Worker still loses ownership. Only restart can retire the
      // intact request under the replacement directory's exclusive lock.
      expect(await reconcile()).toEqual({ status: "cancelled", id });
      expect(review).not.toHaveBeenCalled();
      expect(updates.history(target)[0]).toMatchObject({
        id,
        status: "failed",
        error: "cancelled",
        cancellationReason: "storage_changed",
      });
    }
    if (fault === "unbound")
      expect(await reconcile()).toEqual({ status: "blocked" });
    expect(f.host).not.toHaveBeenCalled();
  },
);

it("keeps v1 byte exact and refuses removed batch headers", () => {
  const common = {
    id: "updop_pack",
    revision: 2,
    expectedActive: null,
    action: "activate",
    owner: "owner",
    engine: "lualatex",
    runtimeDigest: "sha256:" + "a".repeat(64),
  } as const;
  const one = { fontId: "font_" + "1".repeat(32), scope: "private" } as const;
  const two = { fontId: "font_" + "2".repeat(32), scope: "shared" } as const;
  expect(fontSwitchHeader({ ...common, ...one }).toString()).toBe(
    JSON.stringify([
      "font-load-v1",
      common.id,
      2,
      null,
      "activate",
      "owner",
      one.fontId,
      "private",
      "lualatex",
      common.runtimeDigest,
    ]) + "\n",
  );
  const obsolete = { ...common, ...one, registrations: [one, two] };
  expect(() => fontSwitchHeader(obsolete)).toThrow();
});
