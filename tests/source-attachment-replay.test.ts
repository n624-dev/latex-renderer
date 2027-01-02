import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RendererDatabase } from "@latex-renderer/database";
import * as durableStorage from "../deploy/scripts/durable-storage.mjs";
import * as attachmentDownload from "../packages/remote-mcp-core/src/attachment-download.js";
import { RemoteAttachments } from "../packages/remote-mcp-core/src/attachments.js";
import { zipFiles } from "../packages/renderer-core/src/source-archive.js";
import { RendererSourceStore } from "../packages/renderer-core/src/source-store.js";
import {
  AppError,
  DEFAULT_RESOURCE_LIMITS,
  nowIso,
  sha256Hex,
} from "@latex-renderer/shared";
import { validateAndExtract } from "@latex-renderer/zip-validation";
import { zipIntakeWorkspaces } from "./fixtures/zip-intake.js";

const identity = { userId: "attachment-user", scopes: ["mcp:render"] as const };
const origin = "https://attachments.example.test";
const firstFile = {
  file_id: "file-original",
  download_url: `${origin}/source.zip?token=first`,
};
const reissuedFile = {
  file_id: "file-reattached",
  download_url: `${origin}/source.zip?token=reissued`,
};
const key = "source-attachment-replay";
const operation = "remote_mcp.import_source_attachment";

describe("ChatGPT ZIP attachment replay", () => {
  let database: RendererDatabase;
  let storage: string;
  let sources: RendererSourceStore;
  let attachments: RemoteAttachments;

  beforeEach(async () => {
    database = new RendererDatabase(":memory:");
    storage = await mkdtemp(join(tmpdir(), "source-attachment-replay-"));
    database.migrate();
    database.users.insertInvitation({
      id: identity.userId,
      displayName: "Attachment User",
      role: "user",
      createdBy: "fixture",
      timestamp: nowIso(),
    });
    const limits = DEFAULT_RESOURCE_LIMITS;
    sources = new RendererSourceStore(database, storage, limits, 1024 * 1024);
    attachments = new RemoteAttachments(database, storage, sources, limits);
    vi.stubEnv("REMOTE_MCP_FILE_ORIGINS", origin);
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    database.close();
    await rm(storage, { recursive: true, force: true });
  });

  function archive(text: string) {
    const bytes = Buffer.from(
      `\\documentclass{article}\\begin{document}${text}\\end{document}`,
    );
    return zipFiles([{ path: "章/main.tex", bytes }], sources.zipLimits());
  }

  function download(bytes: Buffer) {
    return vi
      .spyOn(attachmentDownload, "downloadAttachment")
      .mockImplementation((_url, _origins, path) => writeFile(path, bytes));
  }

  async function importZip(file: typeof firstFile) {
    return (await attachments.importSourceAttachment(identity, { file }, key))
      .source;
  }

  it("recovers from expiry and replays only the exact ZIP bytes", async () => {
    const original = await archive("first");
    const different = await archive("other");
    const fetch = download(original).mockRejectedValueOnce(
      new AppError("ATTACHMENT_EXPIRED", "Attachment expired", 409),
    );
    const expiredFile = {
      ...firstFile,
      download_url: `${origin}/source.zip?token=expired`,
    };
    await expect(importZip(expiredFile)).rejects.toMatchObject({
      code: "ATTACHMENT_EXPIRED",
    });
    expect(attachments.sourceAttachmentStatus(identity, key)).toEqual({
      status: "unknown",
    });
    expect(database.sources.list()).toEqual([]);

    const accepted = await importZip(firstFile);
    expect(accepted).toMatchObject({
      sha256: sha256Hex(original),
      size: original.length,
      status: "ready",
      paths: ["章/main.tex"],
    });
    await expect(importZip(reissuedFile)).resolves.toEqual(accepted);
    fetch.mockImplementationOnce((_url, _origins, path) =>
      writeFile(path, different),
    );
    await expect(importZip(firstFile)).rejects.toMatchObject({
      code: "IDEMPOTENCY_CONFLICT",
    });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      expiredFile.download_url,
      firstFile.download_url,
      reissuedFile.download_url,
      firstFile.download_url,
    ]);
    expect(database.sources.list().map(({ id }) => id)).toEqual([accepted.id]);
    await expect(
      readFile(join(storage, "sources", accepted.id, "source.zip")),
    ).resolves.toEqual(original);
    await expect(readdir(join(storage, "sources"))).resolves.toEqual([
      accepted.id,
    ]);
    await expect(zipIntakeWorkspaces(storage)).resolves.toEqual([]);
  });

  it.each([
    { setting: "2", count: 2 },
    { setting: undefined, count: 8 },
    { setting: "1", count: 1 },
  ])(
    "shares $count import slots with PDFs until timed-out DNS work ends",
    async ({ setting, count }) => {
      vi.stubEnv("REMOTE_MCP_MAX_ATTACHMENT_IMPORTS", setting);
      attachments = new RemoteAttachments(
        database,
        storage,
        sources,
        DEFAULT_RESOURCE_LIMITS,
      );
      const endLookup: (() => void)[] = [];
      const fetch = download(await archive("first"));
      for (let attempt = 0; attempt < count; attempt++) {
        fetch.mockImplementationOnce((...args) => {
          args[6]?.(new Promise<void>((resolve) => endLookup.push(resolve)));
          return Promise.reject(
            new AppError("ATTACHMENT_UNAVAILABLE", "Timed out", 504),
          );
        });
        await expect(importZip(firstFile)).rejects.toMatchObject({
          code: "ATTACHMENT_UNAVAILABLE",
        });
      }
      await expect(importZip(firstFile)).rejects.toMatchObject({
        code: "ATTACHMENT_IMPORT_BUSY",
      });
      await expect(
        attachments.requestAttachedPdfInspection(identity, firstFile, key),
      ).rejects.toMatchObject({ code: "ATTACHMENT_IMPORT_BUSY" });
      endLookup.shift()?.();
      await Promise.resolve();
      await expect(importZip(firstFile)).resolves.toMatchObject({
        status: "ready",
      });
    },
  );

  it("uses the configured deadline for standalone downloads", async () => {
    vi.stubEnv("REMOTE_MCP_ATTACHMENT_TIMEOUT_MS", "9876");
    using timer = vi.spyOn(AbortSignal, "timeout");
    await expect(
      attachmentDownload.downloadAttachment(
        firstFile.download_url,
        new Set(),
        join(storage, "blocked"),
        128,
      ),
    ).rejects.toMatchObject({ code: "ATTACHMENT_ORIGIN_INVALID" });
    expect(timer).toHaveBeenCalledWith(9876);
  });

  it("verifies reissued bytes against the Source for an existing URL-bound record", async () => {
    const original = await archive("legacy");
    const accepted = await sources.storeReadySource(
      identity.userId,
      original,
      ["章/main.tex"],
      { oneOffDownload: true },
    );
    const createdAt = nowIso();
    database.security.insertIdempotency({
      actorType: "oauth",
      actorId: identity.userId,
      operation,
      keyHash: sha256Hex(key),
      requestHash: sha256Hex(
        JSON.stringify({
          fileId: firstFile.file_id,
          urlHash: sha256Hex(firstFile.download_url),
        }),
      ),
      resourceId: accepted.id,
      responseCode: 202,
      createdAt,
      expiresAt: new Date(Date.parse(createdAt) + 86_400_000).toISOString(),
    });
    const fetch = download(original);
    expect(attachments.sourceAttachmentStatus(identity, key)).toMatchObject({
      status: "accepted",
      source: { id: accepted.id, sha256: accepted.sha256 },
    });
    expect(fetch).not.toHaveBeenCalled();
    const replay = await importLoose({ file: reissuedFile });
    expect(replay).toMatchObject({
      source: { id: accepted.id, sha256: accepted.sha256 },
    });
    expect(replay).not.toHaveProperty("archiveReceipt");
    expect(replay).not.toHaveProperty("nonUtf8Paths");
    const different = await archive("changed");
    fetch.mockImplementationOnce((_url, _origins, path) =>
      writeFile(path, different),
    );
    await expect(importZip(firstFile)).rejects.toMatchObject({
      code: "IDEMPOTENCY_CONFLICT",
    });
    expect(database.sources.list().map(({ id }) => id)).toEqual([accepted.id]);
  });

  it("discards a partial ZIP on disconnect and accepts a retry with the same key", async () => {
    const original = await archive("interrupted");
    download(original).mockImplementationOnce(async (_url, _origins, path) => {
      await writeFile(path, original.subarray(0, 10));
      throw new Error("Socket disconnected while reading attachment");
    });
    await expect(importZip(firstFile)).rejects.toMatchObject({
      code: "ATTACHMENT_UNAVAILABLE",
    });
    expect(attachments.sourceAttachmentStatus(identity, key)).toEqual({
      status: "unknown",
    });
    expect(database.sources.list()).toEqual([]);
    await expect(readdir(storage)).resolves.toEqual([".zip-intake"]);
    await expect(zipIntakeWorkspaces(storage)).resolves.toEqual([]);
    const accepted = await importZip(reissuedFile);
    expect(accepted).toMatchObject({
      status: "ready",
      sha256: sha256Hex(original),
    });
    expect(attachments.sourceAttachmentStatus(identity, key)).toEqual({
      status: "accepted",
      source: accepted,
      archiveReceipt: { originalName: null, sha256: accepted.sha256 },
      nonUtf8Paths: [],
    });
  });

  it("keeps a receipt unavailable while its committed ZIP is missing", async () => {
    download(await archive("missing"));
    const accepted = await importZip(firstFile);
    await rm(join(storage, "sources", accepted.id, "source.zip"));
    expect(attachments.sourceAttachmentStatus(identity, key)).toEqual({
      status: "unavailable",
    });
    await expect(importZip(reissuedFile)).rejects.toMatchObject({
      code: "SOURCE_NOT_READY",
    });
    expect(database.sources.list().map(({ id }) => id)).toEqual([accepted.id]);
  });

  it("does not revive an unavailable Source and ages out the receipt at 24 hours", async () => {
    download(await archive("retained"));
    const clock = Date.now();
    vi.setSystemTime(clock);
    const accepted = await importZip(firstFile);
    const receipt = () =>
      database.security.idempotency(
        "oauth",
        identity.userId,
        operation,
        sha256Hex(key),
        nowIso(),
      );
    const recorded = receipt();
    expect(recorded?.expires_at).toBe(
      new Date(clock + 86_400_000).toISOString(),
    );
    const deadline = Date.parse(accepted.expiresAt);
    vi.setSystemTime(deadline - 1);
    expect(attachments.sourceAttachmentStatus(identity, key)).toEqual({
      status: "accepted",
      source: accepted,
      archiveReceipt: { originalName: null, sha256: accepted.sha256 },
      nonUtf8Paths: [],
    });
    vi.setSystemTime(deadline);
    expect(attachments.sourceAttachmentStatus(identity, key)).toEqual({
      status: "unavailable",
    });
    expect(database.sources.markDeleting(accepted.id, nowIso())).toBe(1);
    await expect(importZip(reissuedFile)).rejects.toMatchObject({
      code: "SOURCE_NOT_READY",
    });
    expect(database.sources.list().map(({ id }) => id)).toEqual([accepted.id]);
    database.sources.transition(accepted.id, ["deleting"], "deleted", nowIso());
    expect(attachments.sourceAttachmentStatus(identity, key)).toEqual({
      status: "unavailable",
    });
    await expect(importZip(reissuedFile)).rejects.toMatchObject({
      code: "SOURCE_NOT_FOUND",
    });
    expect(database.sources.list()).toEqual([]);
    expect(receipt()).toEqual(recorded);
    vi.setSystemTime(clock + 86_400_000);
    expect(attachments.sourceAttachmentStatus(identity, key)).toEqual({
      status: "unknown",
    });
  });

  it("rejects a ZIP whose bytes change before publication", async () => {
    const original = await archive("first");
    const different = Buffer.from(original);
    different[0] = 0;
    download(original);
    const store = sources.storeReadySourceArchive.bind(sources);
    vi.spyOn(sources, "storeReadySourceArchive").mockImplementationOnce(
      async (userId, path, ...remaining) => {
        await writeFile(path, different);
        return store(userId, path, ...remaining);
      },
    );
    await expect(importZip(firstFile)).rejects.toMatchObject({
      code: "SOURCE_FILE_CHANGED",
    });
    expect(database.sources.list()).toEqual([]);
    await expect(zipIntakeWorkspaces(storage)).resolves.toEqual([]);
    await expect(importZip(reissuedFile)).resolves.toMatchObject({
      sha256: sha256Hex(original),
      status: "ready",
    });
  });

  it("returns one Source when identical ZIP bytes arrive concurrently", async () => {
    const original = await archive("concurrent");
    download(original);
    const [first, second] = await Promise.all([
      importLoose({ file: { ...firstFile, file_name: "原本.zip" } }),
      importLoose({ file: { ...reissuedFile, file_name: "再添付.zip" } }),
    ]);
    expect(second).toEqual(first);
    expect(first.archiveReceipt).toMatchObject({ sha256: sha256Hex(original) });
    expect(first.nonUtf8Paths).toEqual([]);
    expect(database.sources.list().map(({ id }) => id)).toEqual([
      first.source.id,
    ]);
    await expect(readdir(join(storage, "sources"))).resolves.toEqual([
      first.source.id,
    ]);
  });

  it("keeps a receipt hidden until publication commits and rolls back a failed receipt write", async () => {
    const original = await archive("publication");
    download(original);
    let published!: (path: string) => void;
    const atPublication = new Promise<string>((resolve) => {
      published = resolve;
    });
    let resume!: () => void;
    const paused = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const sync = durableStorage.syncPublishedAncestors;
    vi.spyOn(durableStorage, "syncPublishedAncestors").mockImplementationOnce(
      async (path, root) => {
        await sync(path, root);
        published(path);
        await paused;
      },
    );
    const failure = new Error("Injected receipt write failure");
    const insert = database.security.insertIdempotency.bind(database.security);
    const receiptWrite = vi
      .spyOn(database.security, "insertIdempotency")
      .mockImplementationOnce((receipt) => {
        insert(receipt);
        throw failure;
      });
    const pending = importZip(firstFile);
    try {
      const path = await Promise.race([
        atPublication,
        pending.then(() => {
          throw new Error("Import finished before the publication pause");
        }),
      ]);
      expect(database.sources.list()).toMatchObject([{ status: "reserved" }]);
      await expect(readFile(path)).resolves.toEqual(original);
      expect(attachments.sourceAttachmentStatus(identity, key)).toEqual({
        status: "unknown",
      });
      expect(receiptWrite).not.toHaveBeenCalled();
    } finally {
      resume();
      await expect(pending).rejects.toThrow(failure);
    }
    expect(receiptWrite).toHaveBeenCalledTimes(1);
    expect(database.sources.list()).toEqual([]);
    await expect(readdir(join(storage, "sources"))).resolves.toEqual([]);
    expect(attachments.sourceAttachmentStatus(identity, key)).toEqual({
      status: "unknown",
    });

    const accepted = await importZip(reissuedFile);
    expect(attachments.sourceAttachmentStatus(identity, key)).toEqual({
      status: "accepted",
      source: accepted,
      archiveReceipt: { originalName: null, sha256: accepted.sha256 },
      nonUtf8Paths: [],
    });
    expect(database.sources.list()).toMatchObject([
      { id: accepted.id, status: "ready" },
    ]);
    await expect(
      readFile(join(storage, "sources", accepted.id, "source.zip")),
    ).resolves.toEqual(original);
  });

  const files = [
    { ...firstFile, file_name: "章/本文.tex" },
    { ...reissuedFile, file_name: "データ.csv" },
  ] as const;
  const paths = ["章/本文.tex", "章/データ.csv"] as const;

  it("preserves loose bytes and receipts across reordered, reissued files", async () => {
    const tex = Buffer.from("\\input{図}");
    const csv = Buffer.from([0x61, 0x2c, 0xff, 0x0a]);
    const fetch = download(tex).mockImplementation((url, _origins, path) =>
      writeFile(path, url.includes("token=first") ? tex : csv),
    );
    const accepted = await importLoose({ files, paths });
    expect(accepted).toMatchObject({
      source: { status: "ready", paths: paths.toReversed() },
      entrypoint: paths[0],
      nonUtf8Paths: [paths[1]],
      receipts: [
        { originalName: "データ.csv", path: paths[1], sha256: sha256Hex(csv) },
        { originalName: "章/本文.tex", path: paths[0], sha256: sha256Hex(tex) },
      ],
    });
    expect(attachments.sourceAttachmentStatus(identity, key)).toEqual({
      status: "accepted",
      ...accepted,
    });
    const zip = join(storage, "sources", accepted.source.id, "source.zip");
    const bytes = await readFile(zip);
    const extracted = join(storage, "extracted");
    await validateAndExtract(zip, extracted, sources.zipLimits(), paths[0]);
    await expect(readFile(join(extracted, paths[0]))).resolves.toEqual(tex);
    await expect(readFile(join(extracted, paths[1]))).resolves.toEqual(csv);
    await expect(
      importLoose({
        files: files.toReversed().map((file) => ({
          ...file,
          file_id: `new-${file.file_id}`,
          download_url: `${file.download_url}-new`,
        })),
        paths: paths.toReversed(),
      }),
    ).resolves.toEqual(accepted);
    await expect(
      importLoose({
        files: [{ ...files[0], file_name: "renamed.tex" }, files[1]],
        paths,
      }),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    fetch.mockImplementation((_url, _origins, path) => writeFile(path, bytes));
    await expect(importZip(firstFile)).rejects.toMatchObject({
      code: "IDEMPOTENCY_CONFLICT",
    });
    expect(database.sources.list()).toHaveLength(1);
  });

  it.each([
    [["章/main.tex", "章/MAIN.tex"], "章/main.tex", "ZIP_DUPLICATE_PATH"],
    [["main.tex", "main.tex/data.csv"], "main.tex", "ZIP_DUPLICATE_PATH"],
    [["é/main.tex", "é/data.csv"], "é/main.tex", "ZIP_DUPLICATE_PATH"],
    [["main.tex", "data\uD800.csv"], "main.tex", "SOURCE_ATTACHMENT_PATHS"],
    [["main.tex", "other.tex"], undefined, "SOURCE_ATTACHMENT_ENTRYPOINT"],
    [["main.tex", "other.tex"], "missing.tex", "ENTRYPOINT_MISSING"],
  ] as const)(
    "rejects invalid placement or entrypoint %j",
    async (paths, entrypoint, code) => {
      download(Buffer.from("test"));
      await expect(
        importLoose({ files, paths, entrypoint }),
      ).rejects.toMatchObject({ code });
      expect(database.sources.list()).toEqual([]);
      await expect(zipIntakeWorkspaces(storage)).resolves.toEqual([]);
    },
  );

  it("requires all files before accepting the batch or reserving its key", async () => {
    download(Buffer.from("test"))
      .mockImplementationOnce((_url, _origins, path) => writeFile(path, "test"))
      .mockRejectedValueOnce(
        new AppError("ATTACHMENT_EXPIRED", "Attachment expired", 409),
      );
    const input = {
      files: [files[0], reissuedFile],
      paths: [paths[0], "section.tex"],
      entrypoint: paths[0],
    };
    await expect(importLoose(input)).rejects.toMatchObject({
      code: "ATTACHMENT_EXPIRED",
    });
    expect(database.sources.list()).toEqual([]);
    await expect(zipIntakeWorkspaces(storage)).resolves.toEqual([]);
    const accepted = await importLoose(input);
    expect(accepted.entrypoint).toBe(paths[0]);
    expect(accepted.nonUtf8Paths).toEqual([]);
    expect(accepted.receipts).toContainEqual({
      originalName: null,
      path: "section.tex",
      sha256: sha256Hex("test"),
    });
  });

  it.each([false, true])(
    "replays staged encoding after chunk removal (existing digest receipt: %s)",
    async (existingReceipt) => {
      const input = {
        files: [{ file_id: "upload-id", file_name: "本文.tex" }],
      };
      const bytes = Buffer.from([0xe3, 0x81]);
      if (existingReceipt) {
        download(bytes);
        await importLoose({ files: [{ ...firstFile, file_name: "本文.tex" }] });
      }
      const staged = vi.fn((_id: string, path: string) =>
        writeFile(path, bytes),
      );
      const accepted = await attachments.importSourceAttachment(
        identity,
        input,
        key,
        staged,
      );
      expect(accepted).toMatchObject({
        source: { status: "ready", paths: ["本文.tex"] },
        entrypoint: "本文.tex",
        nonUtf8Paths: ["本文.tex"],
      });
      staged.mockRejectedValue(new Error("Upload discarded"));
      await expect(
        attachments.importSourceAttachment(identity, input, key, staged),
      ).resolves.toEqual(accepted);
      expect(staged).toHaveBeenCalledTimes(1);
    },
  );

  function importLoose(
    input: Parameters<RemoteAttachments["importSourceAttachment"]>[1],
  ) {
    return attachments.importSourceAttachment(identity, input, key);
  }
});
