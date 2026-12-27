import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { afterEach, beforeEach, expect, it } from "vitest";
import yazl from "yazl";
import { RendererDatabase } from "@latex-renderer/database";
import {
  DEFAULT_RESOURCE_LIMITS,
  nowIso,
  sha256Hex,
} from "@latex-renderer/shared";
import { RemoteRenderService } from "../packages/remote-mcp-core/src/index.js";
import { zipFiles } from "../packages/renderer-core/src/source-archive.js";
import { RendererSourceStore } from "../packages/renderer-core/src/source-store.js";

const owner = { userId: "owner", scopes: ["mcp:render"] } as const;
const other = { userId: "other", scopes: ["mcp:render"] } as const;
const quota = 100 * 1024 * 1024;
let database: RendererDatabase;
let storage: string;
let sources: RendererSourceStore;
let remote: RemoteRenderService;

beforeEach(async () => {
  storage = await mkdtemp(join(tmpdir(), "source-reuse-contract-"));
  database = new RendererDatabase(":memory:");
  database.migrate();
  for (const { userId } of [owner, other])
    database.users.insertInvitation({
      id: userId,
      displayName: userId,
      role: "user",
      createdBy: "fixture",
      timestamp: nowIso(),
    });
  sources = new RendererSourceStore(
    database,
    storage,
    DEFAULT_RESOURCE_LIMITS,
    quota,
  );
  remote = new RemoteRenderService(
    database,
    storage,
    "test",
    "https://renderer.example.test",
  );
});

afterEach(async () => {
  database.close();
  await rm(storage, { recursive: true, force: true });
});

const text = "\\documentclass{article}\\begin{document}A\\end{document}\n";
const tex = (content: string) => [{ path: "main.tex", text: content }];
const identity = (archive: Buffer) =>
  [archive.length, sha256Hex(archive)] as const;
const canonical = (content: string) =>
  zipFiles(
    [{ path: "main.tex", bytes: Buffer.from(content) }],
    sources.zipLimits(),
  );

it("keeps a stored ZIP from another writer reusable next to the generated one", async () => {
  const writer = new yazl.ZipFile();
  writer.addBuffer(Buffer.from(text), "main.tex", {
    compress: false,
    mtime: new Date("2024-01-02T03:04:06Z"),
  });
  writer.end();
  const archive = await buffer(writer.outputStream);
  const stored = await sources.storeReadySource(
    owner.userId,
    archive,
    ["main.tex"],
    { oneOffDownload: true },
  );

  // The same files give another ZIP, and so another Source.
  const generated = await remote.createSource(owner, tex(text));
  expect(generated.id).not.toBe(stored.id);
  await expect(remote.createSource(owner, tex(text))).resolves.toMatchObject({
    id: generated.id,
  });

  // The exact earlier ZIP still needs no transfer and keeps its bytes.
  await expect(
    remote.beginSourceUpload(owner, ...identity(archive)),
  ).resolves.toMatchObject({
    sourceId: stored.id,
    receivedBytes: archive.length,
  });
  expect(database.sources.get(stored.id)).toEqual(stored);
  await expect(readFile(sources.sourcePath(stored))).resolves.toEqual(archive);
  expect(database.sources.list()).toHaveLength(2);
});

it("answers the same for content of another user as for unknown content", async () => {
  const known = await canonical(text);
  const unknownText = text.replace("A", "B");
  const unknown = await canonical(unknownText);
  expect(unknown).toHaveLength(known.length);
  const existing = await remote.createSource(owner, tex(text));
  expect(existing.sha256).toBe(sha256Hex(known));

  const reservations = [
    await remote.beginSourceUpload(other, ...identity(known)),
    await remote.beginSourceUpload(other, ...identity(unknown)),
  ];
  for (const reservation of reservations) {
    expect(reservation.sourceId).not.toBe(existing.id);
    expect({
      ...reservation,
      uploadId: "",
      sourceId: "",
      expiresAt: "",
    }).toEqual({
      uploadId: "",
      sourceId: "",
      expiresAt: "",
      expectedBytes: known.length,
      receivedBytes: 0,
      maxChunkBytes: reservations[0]?.maxChunkBytes,
    });
  }

  const usage = () => database.jobs.storageUsageForUser(other.userId);
  const before = usage();
  const first = await remote.createSource(other, tex(text));
  const charged = usage() - before;
  const second = await remote.createSource(other, tex(unknownText));
  expect(usage() - before - charged).toBe(charged);
  expect(first.id).not.toBe(existing.id);
  const hidden = { id: "", sha256: "", createdAt: "", expiresAt: "" };
  expect({ ...first, ...hidden }).toEqual({ ...second, ...hidden });

  // Another user's Source ID looks like an ID which does not exist.
  const failure = (sourceId: string) =>
    remote.uploadSourceChunk(other, sourceId, 0, "AA==").then(
      () => undefined,
      (error: unknown) => {
        const { code, status, message } = error as {
          code: string;
          status: number;
          message: string;
        };
        return { code, status, message };
      },
    );
  const missing = await failure(`source_${"0".repeat(32)}`);
  expect(missing).toMatchObject({ code: "SOURCE_NOT_FOUND" });
  expect(await failure(existing.id)).toEqual(missing);
});
