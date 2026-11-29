import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { arch, cpus, platform, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { DEFAULT_RESOURCE_LIMITS } from "@latex-renderer/shared";
import {
  sourceArchiveEntrypoint as entrypoint,
  sourceArchiveFiles,
} from "../../tests/fixtures/source-archive.mjs";

const producers = ["web", "cli-local-mcp", "remote-mcp", "draft-stream"];
const files = [
  ...sourceArchiveFiles,
  {
    path: "素材/noise.dat",
    bytes: createHash("shake256", { outputLength: 256 * 1024 })
      .update("source-archive-benchmark-v1")
      .digest(),
  },
];
const limits = DEFAULT_RESOURCE_LIMITS;
const zipLimits = {
  maxArchiveBytes: limits.maxUploadBytes,
  maxExtractedBytes: limits.maxExtractedBytes,
  maxFileBytes: limits.maxUploadBytes,
  maxFiles: limits.maxFileCount,
  maxEntries: limits.maxZipEntries,
  maxDepth: 10,
  maxNameLength: 200,
};
const warmups = 3;
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

if (process.argv[2] === "--measure") {
  const [, , , producer, root, samples] = process.argv;
  console.log(JSON.stringify(await measure(producer, root, Number(samples))));
} else {
  const samples = Number(process.argv[2] ?? 30);
  assert(
    process.argv.length <= 3 && Number.isSafeInteger(samples) && samples > 0,
    "Usage: node deploy/ci/source-archive-benchmark.mjs [samples]",
  );
  const root = await mkdtemp(join(tmpdir(), "source-archive-benchmark-"));
  try {
    for (const { path, bytes } of files) {
      const target = join(root, "project", path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes);
    }
    const timings = {};
    const archives = {};
    for (const producer of producers) {
      timings[producer] = JSON.parse(
        execFileSync(
          process.execPath,
          [import.meta.filename, "--measure", producer, root, String(samples)],
          { encoding: "utf8" },
        ),
      );
      archives[producer] = await readFile(join(root, `${producer}.zip`));
      assert(
        archives[producer].equals(archives.web),
        `${producer} ZIP differs`,
      );
    }
    const source = await verifySourceIdentity(root, archives);
    console.log(
      JSON.stringify(
        {
          environment: {
            node: process.version,
            platform: platform(),
            arch: arch(),
            cpu: cpus()[0]?.model,
          },
          fixture: {
            files: files.length,
            bytes: files.reduce((total, file) => total + file.bytes.length, 0),
            entrypoint,
          },
          samples,
          warmups,
          sha256: sha256(archives.web),
          zipBytes: archives.web.length,
          timings,
          source,
        },
        null,
        2,
      ),
    );
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}

async function measure(producer, root, samples) {
  const project = join(root, "project");
  const destination = join(root, `${producer}-run.zip`);
  const generate = await archiveGenerator(producer, project, destination);
  let reference;
  let cpuMicroseconds = 0;
  const wallMilliseconds = [];
  for (let index = -warmups; index < samples; index++) {
    const cpuStart = process.cpuUsage();
    const start = performance.now();
    const result = await generate();
    const elapsed = performance.now() - start;
    const cpu = process.cpuUsage(cpuStart);
    if (index >= 0) {
      cpuMicroseconds += cpu.user + cpu.system;
      wallMilliseconds.push(elapsed);
    }
    const archive =
      result === undefined
        ? await readFile(destination)
        : Buffer.from(result.buffer, result.byteOffset, result.byteLength);
    reference ??= archive;
    assert(archive.equals(reference), `${producer} changed bytes between runs`);
    if (result === undefined) await rm(destination);
  }
  const maxRssKiB = process.resourceUsage().maxRSS;
  await writeFile(join(root, `${producer}.zip`), reference);
  wallMilliseconds.sort((left, right) => left - right);
  return {
    meanWallMs:
      wallMilliseconds.reduce((total, value) => total + value, 0) / samples,
    p50WallMs: wallMilliseconds[Math.ceil(samples / 2) - 1],
    meanCpuMs: cpuMicroseconds / samples / 1000,
    maxRssKiB,
  };
}

async function archiveGenerator(producer, project, destination) {
  if (producer === "web") {
    const { zipSourceFiles } =
      await import("../../apps/admin-web/dist/assets/render-script.js");
    const inputs = files.map(({ path, bytes }) => ({ name: path, bytes }));
    return () =>
      zipSourceFiles(inputs, zipLimits.maxFiles, {
        maxBytes: zipLimits.maxArchiveBytes,
        error: () => new Error("Source exceeds Web archive limit"),
      });
  }
  if (producer === "cli-local-mcp") {
    const { createProjectArchive } =
      await import("../../packages/client-core/dist/index.js");
    return async () => {
      await createProjectArchive(
        project,
        destination,
        entrypoint,
        undefined,
        undefined,
        limits,
      );
    };
  }
  const { readDirectoryFiles, writeZipFiles, zipFiles } =
    await import("../../packages/renderer-core/dist/source-archive.js");
  if (producer === "remote-mcp")
    return () => zipFiles(files.toReversed(), zipLimits);
  assert.equal(producer, "draft-stream");
  return async () => {
    const entries = await readDirectoryFiles(project, "", {
      files: 0,
      bytes: 0,
      maxFiles: zipLimits.maxFiles,
      maxBytes: zipLimits.maxExtractedBytes,
      maxFileBytes: zipLimits.maxFileBytes,
    });
    await writeZipFiles(entries, destination, zipLimits);
  };
}

async function verifySourceIdentity(root, archives) {
  const { RendererDatabase } = await import("@latex-renderer/database");
  const { ApiKeyService } = await import("@latex-renderer/auth");
  const { TicketService } = await import("@latex-renderer/ticket");
  const { AdminJobsService } =
    await import("../../apps/admin-api/dist/services/jobs.js");
  const { SourceTicketsService } =
    await import("../../apps/internal-api/dist/services/source-tickets.js");
  const { createRendererApp } =
    await import("../../apps/renderer-api/dist/app.js");
  const { uploadProjectSource } =
    await import("../../packages/client-core/dist/index.js");
  const { createMcpOperations } =
    await import("../../packages/mcp-core/dist/index.js");
  const { RendererSourceStore } =
    await import("../../packages/renderer-core/dist/source-store.js");
  const { RemoteRenderService } =
    await import("../../packages/remote-mcp-core/dist/remote-render-service.js");
  const database = new RendererDatabase(":memory:");
  try {
    database.migrate();
    const userId = "benchmark-user";
    const timestamp = new Date().toISOString();
    database.users.insertInvitation({
      id: userId,
      displayName: "Benchmark",
      role: "user",
      createdBy: userId,
      timestamp,
    });
    const web = database.webPrincipals.ensure(userId);
    const apiKeys = new ApiKeyService(
      database,
      new Map([["v1", Buffer.alloc(32, 1)]]),
      "v1",
    );
    const key = apiKeys.create("render");
    const serviceAccountId = "benchmark-account";
    database.serviceAccounts.insert({
      id: serviceAccountId,
      ownerUserId: userId,
      name: "CLI and Local MCP",
      clientType: "generic",
      timestamp,
    });
    database.apiKeys.insert({
      ...key,
      serviceAccountId,
      name: "Benchmark",
      scopes: ["render:create", "render:read:own"],
      createdAt: timestamp,
      createdBy: userId,
    });
    const tickets = new TicketService(
      database,
      "benchmark",
      "renderer",
      { kid: "v1", secret: Buffer.alloc(32, 2) },
      [],
    );
    const storageRoot = join(root, "storage");
    const rendererPublicUrl = "https://renderer.invalid";
    const maxUserStorageBytes = 20 * 1024 * 1024;
    await mkdir(storageRoot);
    const sourceTickets = new SourceTicketsService({
      database,
      tickets,
      rendererPublicUrl,
      maxUserStorageBytes,
    });
    const browserJobs = new AdminJobsService({
      database,
      storageRoot,
      maxUserStorageBytes,
      renderTickets: { tickets, rendererPublicUrl },
    });
    const renderer = createRendererApp({
      database,
      tickets,
      storageRoot,
      ...limits,
      minFreeStorageBytes: 1,
      artifactRetentionHours: 24,
    });

    const archive = archives.web;
    const fingerprint = { size: archive.length, sha256: sha256(archive) };
    const webActor = { id: userId, type: "user", role: "user", userId };
    const webInput = { apiKeyId: web.api_key_id, ...fingerprint };
    const first = await browserJobs.createSource(
      webActor,
      webInput,
      randomUUID(),
    );
    assert.equal(first.value.uploadRequired, true);
    const { sourceId, uploadTicket, uploadUrl } = first.value;
    const upload = await renderer.request(uploadUrl, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${uploadTicket}`,
        "Content-Type": "application/zip",
        "Content-Length": String(archive.length),
      },
      body: archive,
    });
    assert.equal(upload.status, 204, await upload.text());
    const again = await browserJobs.createSource(
      webActor,
      webInput,
      randomUUID(),
    );
    assert.equal(again.value.sourceId, sourceId);
    assert.equal(again.value.uploadRequired, false);

    const actor = apiKeys.authenticate(key.token, "render:create");
    const transport = {
      sourceLimits: () => Promise.resolve(limits),
      async createSource(size, sha256, requestId) {
        assert.deepEqual({ size, sha256 }, fingerprint);
        return (await sourceTickets.create(actor, { size, sha256 }, requestId))
          .value;
      },
      uploadSource() {
        assert.fail("Source reuse unexpectedly required a client ZIP upload");
      },
    };
    const project = join(root, "project");
    const cli = await uploadProjectSource(transport, project);
    const local = await createMcpOperations({
      allowedRoots: [project],
      clientFactory: () => Promise.resolve(transport),
    }).uploadSource(project);
    for (const source of [cli, local.result.source]) {
      assert.equal(source.sourceId, sourceId);
      assert.equal(source.uploadRequired, false);
    }

    const remote = new RemoteRenderService(
      database,
      storageRoot,
      "benchmark",
      rendererPublicUrl,
    );
    const remoteFiles = files
      .toReversed()
      .map(({ path, bytes }) => ({ path, base64: bytes.toString("base64") }));
    const remoteSource = await remote.createSource(
      { userId, scopes: ["mcp:render"] },
      remoteFiles,
    );
    assert.equal(remoteSource.id, sourceId);
    assert.equal(remoteSource.sha256, fingerprint.sha256);
    assert.equal(remoteSource.size, fingerprint.size);

    const draft = new RendererSourceStore(
      database,
      storageRoot,
      limits,
      maxUserStorageBytes,
    );
    const saved = await draft.storeReadySourceArchive(
      userId,
      join(root, "draft-stream.zip"),
      files.map(({ path }) => path),
    );
    assert.equal(saved.id, sourceId);
    assert((await readFile(draft.sourcePath(saved))).equals(archive));
    const storedSourceCount = database.raw
      .prepare("SELECT count(*) AS count FROM sources")
      .get().count;
    const storedZipBytes = (await stat(draft.sourcePath(saved))).size;
    assert.equal(storedSourceCount, 1);
    assert.equal(storedZipBytes, fingerprint.size);
    return {
      sourceId,
      webFirstZipUploadBytes: archive.length,
      webRepeatZipUploadBytes: 0,
      cliZipUploadBytes: 0,
      localMcpZipUploadBytes: 0,
      remoteMcpDirectFilesJsonBytes: Buffer.byteLength(
        JSON.stringify({ files: remoteFiles }),
      ),
      storedSourceCount,
      storedZipBytes,
      accountedStorageBytes: database.jobs.storageUsageForUser(userId),
    };
  } finally {
    database.close();
  }
}
