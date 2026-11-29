import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RendererDatabase } from "../packages/database/src/index.js";
import * as attachmentDownload from "../packages/remote-mcp-core/src/attachment-download.js";
import { RemoteAttachments } from "../packages/remote-mcp-core/src/attachments.js";
import { zipFiles } from "../packages/renderer-core/src/source-archive.js";
import { RendererSourceStore } from "../packages/renderer-core/src/source-store.js";
import {
  AppError,
  DEFAULT_RESOURCE_LIMITS,
  nowIso,
  sha256Hex,
} from "../packages/shared/src/index.js";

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
    await expect(
      attachments.importSourceAttachment(identity, expiredFile, key),
    ).rejects.toMatchObject({ code: "ATTACHMENT_EXPIRED" });
    expect(database.sources.list()).toEqual([]);

    const accepted = await attachments.importSourceAttachment(
      identity,
      firstFile,
      key,
    );
    expect(accepted).toMatchObject({
      sha256: sha256Hex(original),
      size: original.length,
      status: "ready",
      paths: ["章/main.tex"],
    });
    await expect(
      attachments.importSourceAttachment(identity, reissuedFile, key),
    ).resolves.toEqual(accepted);
    fetch.mockImplementationOnce((_url, _origins, path) =>
      writeFile(path, different),
    );
    await expect(
      attachments.importSourceAttachment(identity, firstFile, key),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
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
    await expect(readdir(storage)).resolves.toEqual(["sources"]);
  });

  it("verifies reissued bytes against the Source for an existing URL-bound record", async () => {
    const original = await archive("legacy");
    const accepted = await sources.storeReadySource(identity.userId, original, [
      "章/main.tex",
    ]);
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
    await expect(
      attachments.importSourceAttachment(identity, reissuedFile, key),
    ).resolves.toMatchObject({ id: accepted.id, sha256: accepted.sha256 });
    const different = await archive("changed");
    fetch.mockImplementationOnce((_url, _origins, path) =>
      writeFile(path, different),
    );
    await expect(
      attachments.importSourceAttachment(identity, firstFile, key),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    expect(database.sources.list().map(({ id }) => id)).toEqual([accepted.id]);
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
    await expect(
      attachments.importSourceAttachment(identity, firstFile, key),
    ).rejects.toMatchObject({ code: "SOURCE_FILE_CHANGED" });
    expect(database.sources.list()).toEqual([]);
    await expect(readdir(storage)).resolves.toEqual([]);
    await expect(
      attachments.importSourceAttachment(identity, reissuedFile, key),
    ).resolves.toMatchObject({ sha256: sha256Hex(original), status: "ready" });
  });

  it("returns one Source when identical ZIP bytes arrive concurrently", async () => {
    const original = await archive("concurrent");
    download(original);
    const [first, second] = await Promise.all([
      attachments.importSourceAttachment(identity, firstFile, key),
      attachments.importSourceAttachment(identity, reissuedFile, key),
    ]);
    expect(second).toEqual(first);
    expect(database.sources.list().map(({ id }) => id)).toEqual([first.id]);
    await expect(readdir(join(storage, "sources"))).resolves.toEqual([
      first.id,
    ]);
  });
});
