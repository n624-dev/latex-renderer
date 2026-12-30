import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { fontBackupRows } from "../deploy/scripts/backup-boundary.mjs";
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
import {
  dispatchFontSelectionSwitch,
  dispatchFontSwitch,
} from "../packages/renderer-core/src/font-dispatch.js";
import {
  fontUpdateWorker,
  unpackedRegistration,
} from "./helpers/font-evidence.js";
import {
  packSwitchVerifier,
  preparePackEvidence,
} from "../packages/renderer-core/src/font-pack-evidence.js";
import { packGeneration } from "./fixtures/font-pack-generation.js";
import { admitScheduledFontUpdate } from "../packages/renderer-core/src/font-update-admission.js";
import {
  idle,
  operationId,
  policy,
  tick,
} from "./fixtures/scheduled-font-update.js";
import {
  describeBlob,
  file as reviewedFile,
  verifyFixture,
} from "./fixtures/official-font-pack.js";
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
const files = ["1", "2"].map((version) => ({
  ...fontDeclaration,
  version,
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
    .mockResolvedValue(inspected);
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
        ...fontDeclaration,
        version: mode === "pack" ? String(index + 1) : fontDeclaration.version,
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

it.each([
  "wrong owner",
  "digest",
  "face",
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
      const last =
        fault === "face" ? frame.replace('"fsType":0', '"fsType":2') : frame;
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
      packFilesSha256: null,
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

it("keeps v1 byte exact and binds each v2 ID and scope once in order", () => {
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
  const header = (
    registrations: { fontId: string; scope: "private" | "shared" }[],
  ) => fontSwitchHeader({ ...common, registrations });
  expect(header([one, two])).not.toEqual(header([two, one]));
  expect(header([one, two])).not.toEqual(
    fontSwitchHeader({
      ...common,
      registrations: [one, { ...two, scope: "private" }],
    }),
  );
  for (const invalid of [
    [],
    [one],
    [one, one],
    Array.from({ length: 17 }, (_, i) => ({
      ...one,
      fontId: "font_" + i.toString(16).padStart(32, "0"),
    })),
  ])
    expect(() => header(invalid)).toThrow();
});

type Generation = ReturnType<typeof packGeneration>;

// Use the scheduled grant and the independently verified B14 plan for the
// pack sent to the Worker. Existing successes can predate this admission.
async function scheduledPack(
  { db, storage }: ReturnType<typeof fixture>,
  { prepare, target, updates, revision }: Generation,
  ...args: Parameters<Generation["prepare"]>
) {
  updates.configure(target, revision(), policy);
  const plan = prepare(...args);
  const { evidence } = await preparePackEvidence(
    plan.source,
    plan.read,
    () => {},
  );
  const observedAt = Date.now();
  const state = {
    ...idle,
    refreshEvents: [{ ...tick, at: new Date(observedAt).toISOString() }],
  };
  const candidate = {
    targetId: target,
    revision: revision(),
    ownerId: "owner",
    securityVersion: 1,
    priority: plan.request.priority,
    pin: plan.request.pin,
    operationId,
    reviewSha256: sha256Hex(JSON.stringify(evidence)),
    packFilesSha256: evidence.filesSha256,
  };
  const lost = new Error("owner stopped after staging");
  let prepared:
    { op: ReturnType<Generation["start"]>; ids: string[] } | undefined;
  await expect(
    admitScheduledFontUpdate(
      {
        database: db,
        root: storage,
        updateManager: { state: () => Promise.resolve(state) },
      },
      candidate,
      () => ({
        ...candidate,
        observedAt,
        expiresAt: observedAt + fontUploadTimeoutMs,
        revoked: false,
        evidence,
        files: [...plan.request.files],
      }),
      async (id) => {
        const op = plan.bind(id);
        prepared = { op, ids: await op.stage() };
        throw lost;
      },
    ),
  ).rejects.toBe(lost);
  return defined(prepared);
}

async function stageSelection(
  start:
    | Generation["start"]
    | { f: ReturnType<typeof fixture>; generation: Generation },
  version: number,
  count = 2,
  singleFaces = false,
  isCurrent?: () => boolean,
) {
  // The dependency contributes one face. Fill the 16-file case to exactly
  // 32 faces, with a different review for the shareable root collections.
  const members = Array.from({ length: count - 1 }, (_, i) => {
    const bytes = Buffer.from(`content-${version}-${i}`);
    const original = describeBlob(bytes);
    const entry: typeof reviewedFile = {
      ...reviewedFile,
      original,
      filename: `File${i}.${singleFaces ? "ttf" : "ttc"}`,
      source: {
        ...reviewedFile.source,
        itemId: `item${i}`,
        artifact: original,
      },
      license: {
        ...reviewedFile.license,
        rights: {
          ...reviewedFile.license.rights,
          thirdPartyRender: "allow",
          sharedUse: "allow",
          distributeOriginal: "allow",
        },
      },
      faces: Array.from(
        { length: singleFaces ? 1 : count === 16 && i === 0 ? 3 : 2 },
        (_, index) => {
          const family = `Test${i}Face${index}`;
          return {
            ...defined(reviewedFile.faces[0]),
            index,
            family,
            postScriptName: family + "-Regular",
          };
        },
      ),
    };
    const inspection = fontInspectionSchema.parse({
      original,
      output: original,
      unpack: null,
      filename: entry.filename,
      faces: entry.faces.map((face) => ({ ...faces[0], ...face })),
    });
    return { entry, inspection, bytes };
  });
  const stage = async () => {
    if (typeof start !== "function")
      return scheduledPack(start.f, start.generation, version, members);
    const op = start(version, members);
    return { op, ids: await op.stage(isCurrent) };
  };
  const { op, ids } = await stage();
  const inputs = op.inspections.map((inspection) => ({
    inspection,
    bytes: op.read(inspection.output.sha256),
  }));
  return { ...op, ids, inputs };
}

it("exposes a whole pack only at commit to readers and collectors unaware of update roles", async () => {
  const { db, storage, config } = fixture();
  const { updates, revision, start } = packGeneration(db, storage, "owner");
  const prior = await stageSelection(start, 1);
  await updates.switchSelection(
    storage,
    {
      action: "activate",
      id: prior.id,
      revision: revision(),
      expectedActive: null,
    },
    fontUpdateWorker(),
    packSwitchVerifier(prior.source),
  );
  const inventory = fontBackupRows(db.raw);

  // Reopen at each boundary. Use the old owner list, direct Job admission
  // and GC predicates without selectableFont or knowledge of update tables.
  function observe(path: string, published: string[] = []) {
    const reader = new RendererDatabase(path);
    try {
      const expected = [...prior.ids, ...published].sort();
      const rows = reader.raw
        .prepare(
          `SELECT id FROM font_versions
        WHERE (owner_user_id=? OR (scope='shared' AND (state='ready'
          OR EXISTS (SELECT 1 FROM users WHERE id=? AND role<>'user'))))
        AND state IN ('ready','disabled') ORDER BY id`,
        )
        .all("owner", "owner");
      expect(rows.map((row) => row.id)).toEqual(expected);
      const direct = reader.raw.prepare(`SELECT sha256 FROM font_versions
        WHERE id=? AND state IN ('ready','disabled') AND (owner_user_id=? OR scope='shared')`);
      const expired =
        "(state='deleting' OR (state='staging' AND expires_at<=?))";
      const future = "2199-01-01T00:00:00.000Z";
      expect(
        reader.raw
          .prepare(
            `SELECT id FROM font_versions WHERE ${expired} ORDER BY created_at LIMIT 1`,
          )
          .all(future),
      ).toEqual([]);
      const remove = reader.raw.prepare(
        `DELETE FROM font_versions WHERE id=? AND sha256=? AND ${expired}`,
      );
      const all = reader.raw
        .prepare("SELECT id,sha256 FROM font_versions")
        .all();
      expect(all).toHaveLength(4);
      for (const { id, sha256 } of all) {
        expect(remove.run(String(id), String(sha256), future).changes).toBe(0);
        if (expected.includes(String(id))) {
          expect(direct.get(String(id), "owner")).toEqual({ sha256 });
          expect(
            sha256Hex(readFileSync(join(storage, "fonts", String(sha256)))),
          ).toBe(sha256);
        } else expect(direct.get(String(id), "owner")).toBeUndefined();
      }
      expect(reader.fonts.list("owner").map((row) => row.id)).toEqual(
        published.length ? [...published].sort() : [...prior.ids].sort(),
      );
      return fontBackupRows(reader.raw);
    } finally {
      reader.close();
    }
  }

  const partial = join(storage, "partial.db");
  let captured = false;
  const next = await stageSelection(start, 2, 2, false, () => {
    if (
      !captured &&
      !db.raw.isTransaction &&
      db.raw.prepare("SELECT 1 FROM font_update_staging").get() &&
      readdirSync(join(storage, "fonts")).some(
        (name) =>
          /^[a-f0-9]{64}$/.test(name) &&
          !inventory.some((item) => item.sha256 === name),
      )
    ) {
      db.raw.prepare("VACUUM INTO ?").run(partial);
      captured = true;
    }
    return true;
  });
  expect(captured).toBe(true);
  expect(observe(partial)).toEqual(inventory);
  const request = {
    action: "activate",
    id: next.id,
    revision: revision(),
    expectedActive: prior.id,
  } as const;
  const verify = packSwitchVerifier(next.source);
  // Even with all bytes now present in the same store, an earlier snapshot
  // cannot infer preparation from hashes or obtain a Worker challenge.
  const incomplete = new RendererDatabase(partial);
  try {
    const worker = fontUpdateWorker();
    const load = vi.spyOn(worker, "loadAndVerify");
    await expect(
      new FontUpdates(incomplete.raw).switchSelection(
        storage,
        request,
        worker,
        verify,
      ),
    ).rejects.toThrow();
    expect(load).not.toHaveBeenCalled();
  } finally {
    incomplete.close();
  }
  const persisted = observe(config.databasePath);
  expect(persisted.length).toBeGreaterThan(inventory.length);
  expect(() => db.fonts.finish(defined(next.ids[0]), "ready")).toThrow(
    /still staged/,
  );
  const afterLoad = vi.fn(() => {
    expect(observe(config.databasePath)).toEqual(persisted);
    return Promise.reject(new Error("stop after load"));
  });
  await expect(
    updates.switchSelection(
      storage,
      request,
      {
        ...fontUpdateWorker(),
        recheckHandoff: afterLoad,
      },
      verify,
    ),
  ).rejects.toThrow(/stop after load/);
  expect(afterLoad).toHaveBeenCalledOnce();
  for (const remaining of [1, 0]) {
    db.raw
      .exec(`CREATE TEMP TRIGGER stop_publication AFTER UPDATE OF state ON font_versions
      WHEN NEW.state='ready' AND (SELECT count(*) FROM font_versions WHERE state='staging')=${remaining}
      BEGIN SELECT RAISE(ABORT,'stop before commit'); END`);
    await expect(
      updates.switchSelection(storage, request, fontUpdateWorker(), verify),
    ).rejects.toThrow(/stop before commit/);
    db.raw.exec("DROP TRIGGER stop_publication");
    expect(observe(config.databasePath)).toEqual(persisted);
  }
  // Both row updates have succeeded on the writer. Stop immediately before
  // SQLite commits and check the view from a separate connection.
  const exec = db.raw.exec.bind(db.raw);
  const stop = vi.spyOn(db.raw, "exec").mockImplementation((sql) => {
    if (
      sql === "COMMIT" &&
      db.raw
        .prepare(
          "SELECT 1 FROM font_update_operations WHERE id=? AND status='succeeded'",
        )
        .get(next.id)
    ) {
      const reader = new RendererDatabase(config.databasePath, {
        readonly: true,
      });
      try {
        const query =
          "SELECT id FROM font_versions WHERE owner_user_id='owner' AND state IN ('ready','disabled') ORDER BY id";
        expect(db.raw.prepare(query).all()).toHaveLength(4);
        expect(
          reader.raw
            .prepare(query)
            .all()
            .map((row) => row.id),
        ).toEqual([...prior.ids].sort());
      } finally {
        reader.close();
      }
      throw new Error("stop at commit");
    }
    exec(sql);
  });
  await expect(
    updates.switchSelection(storage, request, fontUpdateWorker(), verify),
  ).rejects.toThrow(/stop at commit/);
  stop.mockRestore();
  expect(observe(config.databasePath)).toEqual(persisted);
  await updates.switchSelection(storage, request, fontUpdateWorker(), verify);
  expect(observe(config.databasePath, next.ids)).toEqual(persisted);
  await expect(
    updates.switchSelection(storage, request, fontUpdateWorker(), verify),
  ).rejects.toThrow();
});

it.each([
  "activate",
  "rollback",
  "sixteen",
  "xe activate",
  "xe rollback",
  "xe no verifier",
  "no verifier",
  "missing proof",
  "invalid proof",
  "wrong pins",
  "rollback wrong pins",
  "rollback busy",
  "rollback raced",
  "missing dependency",
  "rejected dependency",
  "wrong proof runtime",
  "revoked during proof",
  "cancel during proof",
  "proof changed after verification",
  "prefix",
  "wrong order",
  "changed admission",
  "wrong scope",
  "substitute",
  "partial result",
  "reordered result",
  "wrong output",
  "wrong face",
  "cache",
  "revoked",
  "owner changed",
  "runtime",
  "shutdown",
  "restart",
  "damaged last file",
])(
  "checks one complete ordered selection before rotating the active pack (%s)",
  async (fault) => {
    const f = fixture();
    const { db, config, storage } = f;
    const generation = packGeneration(db, storage, "owner");
    const { updates, target, store, revision, start } = generation;
    const activate = (
      op: Awaited<ReturnType<typeof stageSelection>>,
      expectedActive: string | null,
    ) =>
      updates.switchSelection(
        storage,
        { id: op.id, expectedActive, revision: revision(), action: "activate" },
        fontUpdateWorker(),
        packSwitchVerifier(op.source),
      );
    const xe = fault.startsWith("xe ");
    const prior = await stageSelection(start, 1, 2, xe);
    await activate(prior, null);
    const rollback = fault.startsWith("rollback") || fault === "xe rollback";
    if (rollback) store.change("owner", defined(prior.ids[1]), "share");
    const next = await stageSelection(
      rollback ? start : { f, generation },
      2,
      fault === "sixteen" ? 16 : 2,
      xe,
    );
    if (rollback) await activate(next, prior.id);
    const peer = new RendererDatabase(config.databasePath);
    onTestFinished(() => peer.close());
    let competing: { target: number; id: string } | undefined;
    const startOther = async () => {
      const target = updates.create("owner", "google-fonts", "sample");
      updates.configure(target, 0, {
        enabled: true,
        normal: false,
        security: false,
        pin: null,
      });
      const { record } = unpackedRegistration("owner");
      const { id, stopOwner } = await stageForWorker(
        f,
        target,
        { priority: "normal", type: "apply", pin: defined(record.source) },
        sha256Hex(JSON.stringify(record)),
        () => Promise.resolve([]),
      );
      await stopOwner();
      competing = { target, id };
    };
    if (fault === "rollback busy") await startOther();
    const active = rollback ? next : prior;
    const candidate = rollback ? prior : next;
    const proof = join(storage, "fonts", candidate.current.pin.bundle.sha256);
    if (fault === "missing proof") await unlink(proof);
    if (fault === "invalid proof")
      await writeFile(proof, Buffer.alloc(candidate.current.pin.bundle.size));
    if (fault === "wrong proof runtime")
      config.image = "sha256:" + "d".repeat(64);
    const visible = () =>
      store
        .list("owner")
        .map((row) => row.id)
        .sort();
    const registrations = candidate.ids.map((fontId, i) => ({
      fontId,
      scope:
        (rollback || fault === "wrong scope") && i === 1
          ? ("shared" as const)
          : ("private" as const),
    }));
    const outputs = candidate.inputs.map(({ inspection, bytes }) => ({
      filename: inspection.filename,
      bytes,
    }));
    const common = {
      owner: "owner",
      id: candidate.id,
      revision: revision(),
      expectedActive: active.id,
      action: rollback ? ("rollback" as const) : ("activate" as const),
      engine: xe ? ("xelatex" as const) : ("lualatex" as const),
      runtimeDigest: config.image,
    };
    if (fault === "wrong order") {
      registrations.reverse();
      outputs.reverse();
    }
    if (fault === "prefix") outputs.pop();
    if (fault === "substitute")
      defined(outputs[1]).bytes = defined(outputs[0]).bytes;
    const selection: FontSwitchSelection =
      fault === "prefix"
        ? { ...common, ...defined(registrations[0]) }
        : { ...common, registrations };
    const { state } = await setupRuntime(f);
    const shutdown = new AbortController();
    let allowed = true;
    const pins = structuredClone(
      fault.endsWith("wrong pins") ? active.source.pins : candidate.source.pins,
    );
    const verify = vi.fn(async (...args: Parameters<typeof verifyFixture>) => {
      const claims = await verifyFixture(...args);
      if (sha256Hex(args[1]) === pins[1]?.bundle.sha256) {
        if (fault === "activate" || fault === "rollback")
          expect(
            await reconcileFontUpdate(
              db,
              storage,
              () => "denied",
              candidate.id,
            ),
          ).toEqual({ status: "busy" });
        if (fault === "rejected dependency")
          throw new Error("Dependency no longer trusted");
        if (fault === "revoked during proof") allowed = false;
        if (fault === "cancel during proof") shutdown.abort();
      }
      return claims;
    });
    const verifyPack = vi.fn(
      packSwitchVerifier({
        pins: fault === "missing dependency" ? pins.slice(0, 1) : pins,
        verify,
      }),
    );
    const challenged = vi.fn();
    const single = vi
      .spyOn(reader, "loadFontIsolated")
      .mockRejectedValue(new Error("unexpected single load"));
    const load = vi
      .spyOn(reader, "loadFontsIsolated")
      .mockImplementation(async (...args) => {
        const [settings, files, signal, lease, challenge, engine] = args;
        expect(engine).toBe(selection.engine);
        expect(settings).toBe(config);
        expect(fontLeaseId(config, lease)).toBeDefined();
        expect(
          files.map(({ filename, bytes }) => ({ filename, bytes })),
        ).toEqual(outputs);
        const cache = Buffer.from("one prepared cache");
        const token = await challenge(cache);
        challenged(token);
        expect(token).toHaveLength(32);
        expect(verify).toHaveBeenCalledTimes(2);
        expect(signal.aborted).toBe(false);
        expect(visible()).toEqual([...active.ids].sort());
        const results = candidate.inputs.map(({ inspection }) => ({
          inspection: structuredClone(inspection),
          engines: inspected.engines,
        }));
        if (fault === "partial result") results.pop();
        if (fault === "reordered result") results.reverse();
        if (fault === "wrong output")
          defined(results[1]).inspection.output = defined(
            results[0],
          ).inspection.output;
        if (fault === "wrong face")
          defined(defined(results[1]).inspection.faces[0]).version = "changed";
        if (fault === "cache") cache.fill(0);
        if (fault === "revoked") allowed = false;
        if (fault === "owner changed")
          db.raw.exec("UPDATE users SET security_version=security_version+1");
        if (fault === "runtime") await writeFile(state, "{}");
        if (fault === "shutdown") shutdown.abort();
        if (fault === "rollback raced") await startOther();
        if (fault === "proof changed after verification")
          await writeFile(proof, "damage");
        if (fault === "damaged last file")
          await writeFile(
            join(
              storage,
              "fonts",
              defined(results[1]).inspection.output.sha256,
            ),
            "damage",
          );
        return results;
      });
    const success = [
      "activate",
      "sixteen",
      "rollback",
      "xe activate",
      "xe rollback",
    ].includes(fault);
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
        const directory = await openFontWorkspace(
          storage,
          basename(dirname(workspace)),
          uid,
        );
        try {
          const reply = dispatchFontSelectionSwitch(
            directory,
            uid,
            selection,
            outputs,
            f.abort.signal,
            () => {},
          ).then(
            () => true,
            () => false,
          );
          await Promise.race([ready.wait, reply]);
          const request = defined(await nextFontRequest(storage, uid));
          if (fault === "changed admission") registrations.reverse();
          if (fault === "restart")
            await writeFile(join(workspace, "font-running"), "partial", {
              mode: 0o640,
            });
          const processed = await processFontRequest(
            peer,
            config,
            request,
            shutdown.signal,
            {
              selection,
              ...(fault.endsWith("no verifier") ? {} : { verifyPack }),
              authorized: (current) =>
                allowed &&
                Object.isFrozen(current.registrations) &&
                Object.isFrozen(current.registrations?.[1]),
            },
          );
          if (!processed) f.abort.abort();
          expect(await reply).toBe(success);
        } finally {
          await directory.close();
        }
      },
    );
    expect(visible()).toEqual([...(success ? candidate : active).ids].sort());
    if (fault === "rollback busy" || fault === "rollback raced") {
      const other = defined(competing);
      expect(updates.history(other.target)[0]).toMatchObject({
        id: other.id,
        status: "running",
        role: null,
      });
    }
    expect(
      updates
        .history(target)
        .filter((row) => row.role === "active")
        .map((row) => row.id),
    ).toEqual([success ? candidate.id : active.id]);
    const warmed = ![
      "rollback busy",
      "prefix",
      "wrong order",
      "changed admission",
      "wrong scope",
      "substitute",
      "restart",
    ].includes(fault);
    const checked =
      warmed &&
      !["no verifier", "xe no verifier", "wrong proof runtime"].includes(fault);
    const examined =
      checked &&
      ![
        "missing proof",
        "invalid proof",
        "wrong pins",
        "rollback wrong pins",
        "missing dependency",
      ].includes(fault);
    expect(load).toHaveBeenCalledTimes(Number(warmed));
    expect(verifyPack).toHaveBeenCalledTimes(Number(checked));
    expect(verify.mock.calls.map(([, proof]) => sha256Hex(proof))).toEqual(
      examined ? candidate.source.pins.map((pin) => pin.bundle.sha256) : [],
    );
    const issued =
      examined &&
      ![
        "rejected dependency",
        "revoked during proof",
        "cancel during proof",
      ].includes(fault);
    expect(challenged).toHaveBeenCalledTimes(Number(issued));
    expect(single).not.toHaveBeenCalled();
    expect(f.inspect).not.toHaveBeenCalled();
    expect(f.host).not.toHaveBeenCalled();
  },
);
