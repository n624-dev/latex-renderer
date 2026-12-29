import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import {
  chmod,
  link,
  readFile,
  rename,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { RendererDatabase } from "@latex-renderer/database";
import {
  AppError,
  DEFAULT_RESOURCE_LIMITS,
  sha256Hex,
} from "@latex-renderer/shared";
import { fontUploadTimeoutMs } from "../packages/contracts/src/font-upload.js";
import { fontInspectionSchema } from "../packages/contracts/src/font-supply.js";
import {
  parseDispatch,
  replyLimit,
} from "../packages/database/src/font-handoff.js";
import { RendererFontStore } from "../packages/renderer-core/src/font-store.js";
import { packHeader } from "../packages/renderer-core/src/font-pack.js";
import * as parser from "../packages/renderer-core/src/font-parser.js";
import * as demand from "../deploy/scripts/worker-demand.mjs";
import type { WorkerConfig } from "../apps/renderer-worker/src/config.js";
import * as reader from "../apps/renderer-worker/src/font-inspection.js";
import {
  nextFontRequest,
  processFontRequest,
} from "../apps/renderer-worker/src/font-intake.js";
import {
  recoverFontLease,
  withFontLease,
} from "../apps/renderer-worker/src/font-recovery.js";
import { zipIntakeWorkspaces } from "./fixtures/zip-intake.js";
import { defined } from "./helpers/assert-defined.js";
import { fontDeclaration } from "./helpers/fonts.js";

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

function gate() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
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
