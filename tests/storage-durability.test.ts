import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  open,
  readFile,
  readlink,
  rm,
  writeFile,
  type FileHandle,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  pdfInspectionUploadDirectory,
  RendererDatabase,
} from "@latex-renderer/database";
import {
  DEFAULT_RESOURCE_LIMITS,
  newId,
  nowIso,
  sha256Hex,
} from "@latex-renderer/shared";
import type { WorkerConfig } from "../apps/renderer-worker/src/config.js";
import { recoverPdfInspections } from "../apps/renderer-worker/src/pdf-inspection.js";
import {
  syncArtifactTree,
  syncFile,
} from "../deploy/scripts/durable-storage.mjs";
import { collectSourceTrees } from "../deploy/scripts/source-tree-gc.mjs";
import * as attachmentDownload from "../packages/remote-mcp-core/src/attachment-download.js";
import { RemoteAttachments } from "../packages/remote-mcp-core/src/attachments.js";
import { RemoteSourceUploads } from "../packages/remote-mcp-core/src/source-upload.js";
import { zipFiles } from "../packages/renderer-core/src/source-archive.js";
import { RendererSourceStore } from "../packages/renderer-core/src/source-store.js";

const run = promisify(execFile);
const identity = { userId: "user", scopes: ["mcp:render"] as const };
const origin = "https://attachments.example.test";
const pdf = Buffer.from("%PDF-1.7\n%%EOF\n");
const quota = 20 * 1024 ** 2;

let storage: string;
let database: RendererDatabase;
let databasePath: string;
let synced: string[];
/** Fail the sync of a path relative to the storage root. */
let failSync: (path: string) => string | undefined;

beforeEach(async () => {
  const root = await mkdtemp(join(tmpdir(), "storage-durability-"));
  storage = join(root, "storage");
  await mkdir(storage);
  databasePath = join(root, "renderer.sqlite3");
  database = new RendererDatabase(databasePath);
  database.migrate();
  database.users.insertInvitation({
    id: identity.userId,
    displayName: "User",
    role: "user",
    createdBy: "test",
    timestamp: nowIso(),
  });
  synced = [];
  failSync = () => undefined;
  const probe = await open(storage);
  const prototype = Object.getPrototypeOf(probe) as Pick<FileHandle, "sync">;
  await probe.close();
  const sync = prototype.sync;
  vi.spyOn(prototype, "sync").mockImplementation(async function (
    this: FileHandle,
  ) {
    const path = relative(storage, await readlink(`/proc/self/fd/${this.fd}`));
    const code = failSync(path);
    if (code)
      throw Object.assign(new Error(`Injected ${code}`), {
        code,
        syscall: "fsync",
      });
    await sync.call(this);
    synced.push(path);
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  database.close();
  await rm(dirname(storage), { recursive: true, force: true });
});

const sourceStore = () =>
  new RendererSourceStore(database, storage, DEFAULT_RESOURCE_LIMITS, quota);
const sourceArchive = () =>
  zipFiles(
    [{ path: "main.tex", bytes: Buffer.from("text") }],
    sourceStore().zipLimits(),
  );
const failOn = (target: string, code = "EIO") => {
  failSync = (path) => (path === target ? code : undefined);
};

describe("directory sync support", () => {
  // The warning is reported once per process, so load a fresh module.
  const load = async () => {
    vi.resetModules();
    return import("../deploy/scripts/durable-storage.mjs");
  };

  it.each(["EINVAL", "ENOTSUP"])(
    "continues with one warning when the filesystem reports %s",
    async (code) => {
      const warning = vi.spyOn(console, "warn").mockReturnValue();
      const { syncDirectory } = await load();
      failOn("", code);
      await syncDirectory(storage);
      await syncDirectory(storage);
      expect(
        warning.mock.calls.map(([line]) => JSON.parse(String(line)) as unknown),
      ).toEqual([
        { event: "storage.directory_sync_unsupported", path: storage, code },
      ]);
    },
  );

  it.each(["EIO", "ENOSPC", "EDQUOT"])(
    "reports a directory %s as a failure",
    async (code) => {
      const { syncDirectory } = await load();
      failOn("", code);
      await expect(syncDirectory(storage)).rejects.toMatchObject({ code });
    },
  );

  it("never accepts an unsupported or failed file sync", async () => {
    await writeFile(join(storage, "file"), "contents");
    for (const code of ["EINVAL", "ENOTSUP", "EIO"]) {
      failOn("file", code);
      await expect(syncFile(join(storage, "file"))).rejects.toMatchObject({
        code,
      });
    }
  });
});

it("syncs every artifact but each directory only once, descendants first", async () => {
  await mkdir(join(storage, "previews"));
  await mkdir(join(storage, "svg"));
  const files = Array.from(
    { length: 100 },
    (_, n) => `${n % 2 ? "svg" : "previews"}/page-${n}`,
  );
  for (const file of files) await writeFile(join(storage, file), file);
  await syncArtifactTree(storage, files);
  expect(synced.slice(0, files.length).toSorted()).toEqual(files.toSorted());
  expect(synced.slice(files.length)).toEqual(["previews", "svg", ""]);
});

it("uses WAL with full synchronization for application and maintenance writers", () => {
  const maintenance = new DatabaseSync(databasePath);
  try {
    for (const connection of [database.raw, maintenance]) {
      expect(connection.prepare("PRAGMA journal_mode").get()).toEqual({
        journal_mode: "wal",
      });
      expect(connection.prepare("PRAGMA synchronous").get()).toEqual({
        synchronous: 2,
      });
    }
  } finally {
    maintenance.close();
  }
});

describe("attached PDF uploads", () => {
  const request = () => {
    vi.stubEnv("REMOTE_MCP_FILE_ORIGINS", origin);
    vi.spyOn(attachmentDownload, "downloadAttachment").mockImplementation(
      (_url, _origins, path) => writeFile(path, pdf),
    );
    return new RemoteAttachments(
      database,
      storage,
      sourceStore(),
      DEFAULT_RESOURCE_LIMITS,
    ).requestAttachedPdfInspection(
      identity,
      { file_id: "file", download_url: `${origin}/a.pdf` },
      "attached-pdf",
    );
  };
  const uploads = () =>
    database.raw
      .prepare("SELECT id,pdf_sha256 FROM pdf_inspection_uploads")
      .all() as { id: string; pdf_sha256: string | null }[];
  const root = () =>
    relative(
      storage,
      dirname(pdfInspectionUploadDirectory(storage, newId("pdfupload"))),
    );

  it("syncs the PDF and its directories before recording it as received", async () => {
    let before: string[] | undefined;
    const complete = database.pdfInspections.completeUpload.bind(
      database.pdfInspections,
    );
    vi.spyOn(database.pdfInspections, "completeUpload").mockImplementation(
      (...args) => {
        before = [...synced];
        return complete(...args);
      },
    );
    const { uploadId } = await request();
    const directory = join(root(), uploadId);
    expect(before?.slice(0, 4)).toEqual([
      join(directory, "original", "result.pdf"),
      join(directory, "original"),
      directory,
      root(),
    ]);
    expect(before?.at(-1)).toBe("");
  });

  it.each(["result.pdf", "original", "root", "commit"])(
    "does not accept an upload when %s fails",
    async (at) => {
      let failed = false;
      failSync = (path) => {
        if (failed || !(at === "root" ? path === "" : path.endsWith(at)))
          return;
        failed = true;
        return "EIO";
      };
      if (at === "commit")
        vi.spyOn(database.pdfInspections, "requestUpload").mockImplementation(
          () => {
            throw new Error("Injected commit failure");
          },
        );
      await expect(request()).rejects.toThrow("Injected");
      expect(uploads()).toEqual([]);
      // The removal is durable before the reservation is dropped.
      expect(synced.slice(-2)).toEqual([root(), ""]);
    },
  );

  it("keeps the reservation until expiry can confirm the removal", async () => {
    failOn(root());
    await expect(request()).rejects.toThrow("Injected EIO");
    expect(uploads()).toMatchObject([{ pdf_sha256: null }]);
    database.raw
      .prepare("UPDATE pdf_inspection_uploads SET expires_at=?")
      .run(new Date(0).toISOString());
    const config = { storageRoot: storage, workerId: "worker" } as WorkerConfig;
    await recoverPdfInspections(database, config);
    expect(uploads()).toHaveLength(1);
    failSync = () => undefined;
    await recoverPdfInspections(database, config);
    expect(uploads()).toEqual([]);
  });
});

describe("unpublished Source removal", () => {
  const publish = {
    buffer: async () =>
      sourceStore().storeReadySource(
        "user",
        await sourceArchive(),
        ["main.tex"],
        {
          oneOffDownload: false,
        },
      ),
    archive: async () => {
      const path = join(storage, "staged.zip");
      await writeFile(path, await sourceArchive());
      return sourceStore().storeReadySourceArchive("user", path, ["main.tex"], {
        oneOffDownload: false,
      });
    },
  };

  it.each(["buffer", "archive"] as const)(
    "publishes a new %s Source after truncation and preserves the original",
    async (kind) => {
      const row = await publish[kind]();
      await writeFile(join(storage, row.storage_key), "PK");
      const fresh = await publish[kind]();
      expect(fresh.id).not.toBe(row.id);
      expect(fresh.status).toBe("ready");
      expect(await readFile(join(storage, fresh.storage_key))).toEqual(
        await sourceArchive(),
      );
      expect(database.sources.get(row.id)).toEqual({
        ...row,
        dedupe_eligible: 0,
      });
      expect(await readFile(join(storage, row.storage_key), "utf8")).toBe("PK");
      await expect(publish[kind]()).resolves.toEqual(fresh);
    },
  );

  it.each(["buffer", "archive"] as const)(
    "keeps a %s Source if the transaction reports an error after commit",
    async (kind) => {
      const transaction = database.transaction.bind(database);
      vi.spyOn(database, "transaction").mockImplementation((work) => {
        const result = transaction(work);
        if (database.sources.list().some((row) => row.status === "ready"))
          throw new Error("Injected post-commit failure");
        return result;
      });
      await expect(publish[kind]()).rejects.toThrow(
        "Injected post-commit failure",
      );
      const [row] = database.sources.list();
      if (!row) throw new Error("Missing committed Source");
      expect(row.status).toBe("ready");
      expect(await readFile(join(storage, row.storage_key))).toEqual(
        await sourceArchive(),
      );
    },
  );

  it.each(["buffer", "archive"] as const)(
    "drops a %s reservation only after its removal is durable",
    async (kind) => {
      vi.spyOn(database.sources, "transitionBeforeExpiry").mockImplementation(
        () => {
          // Only the removal can sync after this point.
          synced = [];
          throw new Error("Injected commit failure");
        },
      );
      const discard = vi.spyOn(database.sources, "discardReservation");
      discard.mockImplementationOnce((id) => {
        expect(synced).toEqual(["sources", ""]);
        expect(existsSync(join(storage, "sources", id))).toBe(false);
        return database.sources.discardReservation(id);
      });
      await expect(publish[kind]()).rejects.toThrow("Injected commit failure");
      expect(discard).toHaveBeenCalled();
      expect(database.sources.list()).toEqual([]);
    },
  );

  it.each(["buffer", "archive"] as const)(
    "leaves a %s row for cleanup when its removal cannot be confirmed",
    async (kind) => {
      failOn("sources");
      await expect(publish[kind]()).rejects.toThrow("Injected EIO");
      expect(database.sources.list()).toMatchObject([{ status: "expired" }]);
    },
  );

  it("keeps a staged attachment row until its removal is durable", async () => {
    const uploads = new RemoteSourceUploads(
      database,
      storage,
      sourceStore(),
      DEFAULT_RESOURCE_LIMITS,
      quota,
    );
    const { uploadId } = await uploads.beginSourceUpload(
      identity,
      1,
      sha256Hex("x"),
      true,
    );
    failOn("sources");
    await expect(
      uploads.discardStagedAttachment(identity, uploadId),
    ).rejects.toThrow("Injected EIO");
    expect(database.sources.get(uploadId)?.status).toBe("uploading");
    failSync = () => undefined;
    await uploads.discardStagedAttachment(identity, uploadId);
    expect(database.sources.get(uploadId)).toBeUndefined();
  });

  it("keeps an oversized chunk upload row until its removal is durable", async () => {
    const limits = { ...DEFAULT_RESOURCE_LIMITS, maxFileCount: 1 };
    const store = new RendererSourceStore(database, storage, limits, quota);
    const uploads = new RemoteSourceUploads(
      database,
      storage,
      store,
      limits,
      quota,
    );
    const bytes = await zipFiles(
      ["main.tex", "other.tex"].map((path) => ({
        path,
        bytes: Buffer.from(path),
      })),
      sourceStore().zipLimits(),
    );
    const { uploadId } = await uploads.beginSourceUpload(
      identity,
      bytes.length,
      sha256Hex(bytes),
    );
    await uploads.uploadSourceChunk(
      identity,
      uploadId,
      0,
      bytes.toString("base64"),
    );
    failOn("sources");
    await expect(
      uploads.finalizeSourceUpload(identity, uploadId),
    ).rejects.toThrow("Injected EIO");
    expect(database.sources.get(uploadId)?.status).toBe("uploading");
  });
});

it("keeps a cached Source tree row until its removal is durable", async () => {
  const source = await sourceStore().storeReadySource(
    "user",
    await sourceArchive(),
    ["main.tex"],
    { oneOffDownload: false },
  );
  const id = newId("tree");
  const time = nowIso();
  database.raw
    .prepare("INSERT INTO source_trees VALUES (?,?,?,?,?,?,?,?,?,?)")
    .run(
      id,
      "identity",
      source.id,
      "user",
      "invalid",
      1,
      "{}",
      time,
      time,
      time,
    );
  await mkdir(join(storage, "source-trees", id, "input"), { recursive: true });
  const row = () =>
    database.raw.prepare("SELECT status FROM source_trees WHERE id=?").get(id);
  failOn("source-trees");
  await expect(collectSourceTrees(database.raw, storage)).rejects.toThrow(
    "Injected EIO",
  );
  expect(row()).toEqual({ status: "deleting" });
  failSync = () => undefined;
  await collectSourceTrees(database.raw, storage);
  expect(row()).toBeUndefined();
});

it.each([false, true])(
  "retires a Job after its removal is durable (legacy Source: %s)",
  async (legacySource) => {
    const jobId = `job_${"a".repeat(32)}`;
    const time = nowIso();
    const archive = `jobs/${jobId}/input/source.zip`;
    database.raw
      .exec(`INSERT INTO service_accounts(id,owner_user_id,name,client_type,status,security_version,created_at,updated_at) VALUES('sa','user','test','ci','active',1,'${time}','${time}');
      INSERT INTO api_keys(id,service_account_id,name,prefix,secret_hash,pepper_id,scopes_json,created_at,created_by) VALUES('k','sa','test','test','hash','v1','[]','${time}','test');`);
    database.raw
      .prepare(
        `INSERT INTO jobs(id,user_id,service_account_id,api_key_id,status,renderer_version,source_size,source_sha256,created_at,updated_at,completed_at)
        VALUES (?,'user','sa','k','deleting','test',1,?,?,?,?)`,
      )
      .run(jobId, "0".repeat(64), time, time, time);
    const sourceId = newId("source");
    if (legacySource) {
      database.sources.insertReserved({
        id: sourceId,
        ownerUserId: "user",
        size: 1,
        sha256: "0".repeat(64),
        storageKey: archive,
        timestamp: time,
        expiresAt: time,
      });
      database.sources.transition(sourceId, ["reserved"], "expired", time);
    }
    await mkdir(join(storage, "jobs", jobId, "outputs", "1"), {
      recursive: true,
    });
    await mkdir(join(storage, "jobs", jobId, "input"));
    await writeFile(join(storage, archive), "x");
    const cleanup = (failed: string) => {
      const preload = `
        import fs from "node:fs/promises";
        import { syncBuiltinESMExports } from "node:module";
        const { open } = fs;
        fs.open = async (path, ...args) => {
          const handle = await open(path, ...args);
          if (path === ${JSON.stringify(failed)})
            handle.sync = async () => {
              throw Object.assign(new Error("Injected EIO"), { code: "EIO", syscall: "fsync" });
            };
          return handle;
        };
        syncBuiltinESMExports();`;
      return run(
        process.execPath,
        [
          "--import",
          `data:text/javascript,${encodeURIComponent(preload)}`,
          "deploy/scripts/cleanup.mjs",
        ],
        {
          env: {
            ...process.env,
            DATABASE_PATH: databasePath,
            STORAGE_ROOT: storage,
          },
        },
      ).catch((error: unknown) => error);
    };
    const jobRoot = join(storage, "jobs", jobId);
    await cleanup(legacySource ? jobRoot : dirname(jobRoot));
    expect(database.jobs.get(jobId)).toMatchObject({
      deletion_status: "retry",
    });
    if (legacySource)
      expect(database.sources.get(sourceId)?.status).not.toBe("deleted");
    database.raw.exec(
      "UPDATE jobs SET deletion_next_attempt_at=NULL; UPDATE sources SET deletion_next_attempt_at=NULL",
    );
    if (legacySource) {
      // The Job can finish while the archive's own directory still fails.
      await cleanup(join(jobRoot, "input"));
      expect(database.jobs.get(jobId)?.status).toBe("deleted");
      expect(database.sources.get(sourceId)?.status).not.toBe("deleted");
      database.raw.exec("UPDATE sources SET deletion_next_attempt_at=NULL");
    }
    await cleanup("");
    expect(database.jobs.get(jobId)?.status).toBe("deleted");
    if (legacySource)
      expect(database.sources.get(sourceId)?.status).toBe("deleted");
  },
);
