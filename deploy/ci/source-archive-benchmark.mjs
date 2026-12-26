import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { arch, cpus, platform, release } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { DEFAULT_RESOURCE_LIMITS as limits } from "@latex-renderer/shared";
import {
  sourceArchiveBenchmarkFiles as files,
  sourceArchiveBenchmarkSha256,
  sourceArchiveEntrypoint as entrypoint,
} from "../../tests/fixtures/source-archive.mjs";

// Parent of the first shared fflate writer in #508. Draft already used yazl here.
const baseline = "a0f555b97d8cba3c7a55e48c7b6c8f5dc0a08a30";
const checkout = resolve(import.meta.dirname, "../..");
const producers = ["web", "cli-local-mcp", "remote-mcp", "draft-stream"];
const paths = files.map(({ path }) => path).sort();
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
const archivePath = (root, producer) => join(root, `${producer}.zip`);

if (process.argv[2] === "--measure") {
  const [, , , revisionRoot, project, root, producer, count] = process.argv;
  const load = (workspace, module = "index") =>
    import(
      pathToFileURL(join(revisionRoot, workspace, "dist", `${module}.js`)).href
    );
  const samples = Number(count);
  const result =
    producer === "reuse"
      ? await measureReuse(load, project, root, samples)
      : await measureArchive(load, project, root, producer, samples);
  console.log(JSON.stringify(result));
} else {
  const samples = Number(process.argv[2] ?? 30);
  assert(
    process.argv.length <= 3 && Number.isSafeInteger(samples) && samples > 0,
    "Usage: node deploy/ci/source-archive-benchmark.mjs [samples]",
  );
  const temporary = resolve(process.env.TMPDIR ?? join(checkout, ".tmp"));
  await mkdir(temporary, { recursive: true });
  const root = await mkdtemp(join(temporary, "source-archive-benchmark-"));
  try {
    await compare(root, samples);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}

async function compare(root, samples) {
  const beforeRoot = join(root, "baseline");
  const project = join(root, "project");
  const env = { ...process.env, TMPDIR: root, TZ: "UTC", LC_ALL: "C.UTF-8" };
  const current = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: checkout,
    encoding: "utf8",
  }).trim();
  const workingTreeDirty =
    execFileSync("git", ["status", "--porcelain"], {
      cwd: checkout,
      encoding: "utf8",
    }).length > 0;
  await mkdir(beforeRoot);
  execFileSync(
    "bash",
    [
      "-o",
      "pipefail",
      "-c",
      'git archive "$1" | tar -x -C "$2"',
      "benchmark",
      baseline,
      beforeRoot,
    ],
    { cwd: checkout, stdio: ["ignore", 2, 2] },
  );
  const pnpmOptions = {
    cwd: beforeRoot,
    env: {
      ...env,
      CI: "1",
      COREPACK_HOME: join(root, "corepack"),
      XDG_CACHE_HOME: join(root, "cache"),
      XDG_DATA_HOME: join(root, "data"),
      XDG_STATE_HOME: join(root, "state"),
      PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: "1",
      pnpm_config_store_dir: join(root, "store"),
    },
    stdio: ["ignore", 2, 2],
  };
  execFileSync(
    "pnpm",
    ["--config.workspace-concurrency=2", "install", "--frozen-lockfile"],
    pnpmOptions,
  );
  execFileSync(
    "pnpm",
    [
      "--workspace-concurrency=2",
      "--filter",
      "!@latex-renderer/public-web",
      "--filter",
      "!@latex-renderer/gateway-worker",
      "-r",
      "build",
    ],
    pnpmOptions,
  );

  for (const { path, bytes } of files) {
    const target = join(project, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }
  const revisions = {
    before: { commit: baseline, generation: {} },
    after: { commit: current, workingTreeDirty, generation: {} },
  };
  for (const label of Object.keys(revisions)) await mkdir(join(root, label));
  // Measure both revisions for each producer before moving to the next one.
  for (const producer of [...producers, "reuse"]) {
    for (const [label, data] of Object.entries(revisions)) {
      const revisionRoot = label === "before" ? beforeRoot : checkout;
      const measurement = JSON.parse(
        execFileSync(
          process.execPath,
          [
            import.meta.filename,
            "--measure",
            revisionRoot,
            project,
            join(root, label),
            producer,
            String(samples),
          ],
          { env, encoding: "utf8" },
        ),
      );
      if (producer === "reuse") data.source = measurement;
      else data.generation[producer] = measurement;
    }
  }
  assert(
    revisions.before.source.storedSourceCount > 1,
    "Baseline unexpectedly reused every Source",
  );
  assert.equal(
    revisions.after.source.storedSourceCount,
    1,
    "Shared writer did not reuse every Source",
  );
  for (const [producer, { sha256 }] of Object.entries(
    revisions.after.generation,
  ))
    assert.equal(
      sha256,
      sourceArchiveBenchmarkSha256,
      `${producer} ZIP changed bytes`,
    );
  console.log(
    JSON.stringify(
      {
        environment: {
          node: process.version,
          zlib: process.versions.zlib,
          platform: platform(),
          kernel: release(),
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
        revisions,
      },
      null,
      2,
    ),
  );
}

async function sample(count, run) {
  let cpuMicroseconds = 0;
  const wallMilliseconds = [];
  for (let index = -warmups; index < count; index++) {
    const { operation, finish } = await run();
    const cpuStart = process.cpuUsage();
    const start = performance.now();
    const result = await operation();
    const elapsed = performance.now() - start;
    const cpu = process.cpuUsage(cpuStart);
    if (index >= 0) {
      cpuMicroseconds += cpu.user + cpu.system;
      wallMilliseconds.push(elapsed);
    }
    await finish(result);
  }
  wallMilliseconds.sort((left, right) => left - right);
  return {
    meanWallMs:
      wallMilliseconds.reduce((total, value) => total + value, 0) / count,
    p50WallMs: wallMilliseconds[Math.ceil(count / 2) - 1],
    meanCpuMs: cpuMicroseconds / count / 1000,
    maxRssKiB: process.resourceUsage().maxRSS,
  };
}

async function measureArchive(load, project, root, producer, count) {
  const destination = join(root, "generation-run.zip");
  const operation = await archiveGenerator(
    load,
    producer,
    project,
    destination,
  );
  let reference;
  const timings = await sample(count, () => ({
    operation,
    async finish(result) {
      const archive =
        result === undefined
          ? await readFile(destination)
          : Buffer.from(result.buffer, result.byteOffset, result.byteLength);
      reference ??= archive;
      assert(
        archive.equals(reference),
        `${producer} changed bytes between runs`,
      );
      if (result === undefined) await rm(destination);
    },
  }));
  await writeFile(archivePath(root, producer), reference);
  return { ...timings, zipBytes: reference.length, sha256: sha256(reference) };
}

async function archiveGenerator(load, producer, project, destination) {
  if (producer === "web") {
    // Older revisions keep the archive code in one large module.
    const web = await load("apps/admin-web", "browser/render/zip-writer").catch(
      (error) => {
        if (error.code !== "ERR_MODULE_NOT_FOUND") throw error;
        return load("apps/admin-web", "assets/render-script");
      },
    );
    const inputs = files.map(({ path, bytes }) => ({ name: path, bytes }));
    if (web.zipSourceFiles === undefined)
      return () => web.zipStoredFiles(inputs, zipLimits.maxFiles);
    return () =>
      web.zipSourceFiles(inputs, zipLimits.maxFiles, {
        maxBytes: zipLimits.maxArchiveBytes,
        error: () => new Error("Source exceeds Web archive limit"),
      });
  }
  if (producer === "cli-local-mcp") {
    const { createProjectArchive } = await load("packages/client-core");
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
  const { readDirectoryFiles, writeZipFiles, zipFiles } = await load(
    "packages/renderer-core",
    "source-archive",
  );
  if (producer === "remote-mcp") {
    const inputs = files.toReversed();
    return () => zipFiles(inputs, zipLimits);
  }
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

async function measureReuse(load, project, root, count) {
  const { validateAndExtract } = await load("packages/zip-validation");
  const archives = {};
  for (const producer of producers) {
    const path = archivePath(root, producer);
    const contents = join(root, `extracted-${producer}`);
    const verified = await validateAndExtract(
      path,
      contents,
      zipLimits,
      entrypoint,
    );
    assert.deepEqual(verified.paths.toSorted(), paths);
    for (const file of files)
      assert.deepEqual(await readFile(join(contents, file.path)), file.bytes);
    await rm(contents, { recursive: true });
    const bytes = await readFile(path);
    archives[producer] = { bytes, size: bytes.length, sha256: sha256(bytes) };
  }

  const { RendererDatabase } = await load("packages/database");
  const { ApiKeyService } = await load("packages/auth");
  const { TicketService } = await load("packages/ticket");
  const { AdminJobsService } = await load("apps/admin-api", "services/jobs");
  const { SourceTicketsService } = await load(
    "apps/internal-api",
    "services/source-tickets",
  );
  const { createRendererApp } = await load("apps/renderer-api", "app");
  const { uploadProjectSource } = await load("packages/client-core");
  const { createMcpOperations } = await load("packages/mcp-core");
  const { RendererSourceStore } = await load(
    "packages/renderer-core",
    "source-store",
  );
  const { RemoteRenderService } = await load(
    "packages/remote-mcp-core",
    "remote-render-service",
  );
  const remoteFiles = files
    .toReversed()
    .map(({ path, bytes }) => ({ path, base64: bytes.toString("base64") }));
  const remoteMcpDirectFilesJsonBytes = Buffer.byteLength(
    JSON.stringify({ files: remoteFiles }),
  );
  const userId = "benchmark-user";
  const storageRoot = join(root, "storage");
  const draftPath = join(storageRoot, "draft.zip");
  const rendererPublicUrl = "https://renderer.invalid";
  const maxUserStorageBytes = 20 * 1024 * 1024;
  let source;
  const timings = await sample(count, async () => {
    const database = new RendererDatabase(":memory:");
    database.migrate();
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
    const actor = apiKeys.authenticate(key.token, "render:create");
    const tickets = new TicketService(
      database,
      "benchmark",
      "renderer",
      { kid: "v1", secret: Buffer.alloc(32, 2) },
      [],
    );
    await mkdir(storageRoot);
    await copyFile(archivePath(root, "draft-stream"), draftPath);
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
    const remote = new RemoteRenderService(
      database,
      storageRoot,
      "benchmark",
      rendererPublicUrl,
    );
    const draft = new RendererSourceStore(
      database,
      storageRoot,
      limits,
      maxUserStorageBytes,
    );
    const webActor = { id: userId, type: "user", role: "user", userId };
    const { size, sha256, bytes } = archives.web;
    const webInput = { apiKeyId: web.api_key_id, size, sha256 };
    const reserveWeb = async () =>
      (await browserJobs.createSource(webActor, webInput, randomUUID())).value;
    const first = await reserveWeb();
    assert.equal(first.uploadRequired, true);
    await upload(first, bytes);

    async function upload({ uploadTicket, uploadUrl }, body) {
      const response = await renderer.request(uploadUrl, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${uploadTicket}`,
          "Content-Type": "application/zip",
          "Content-Length": String(body.length),
        },
        body,
      });
      assert.equal(response.status, 204, await response.text());
    }
    let clientUploadBytes = 0;
    const transport = {
      sourceLimits: () => Promise.resolve(limits),
      async createSource(size, sha256, requestId) {
        return (await sourceTickets.create(actor, { size, sha256 }, requestId))
          .value;
      },
      async uploadSource(ticket, path, size) {
        const bytes = await readFile(path);
        assert.equal(bytes.length, size);
        await upload(ticket, bytes);
        clientUploadBytes += size;
      },
    };
    const local = createMcpOperations({
      allowedRoots: [project],
      clientFactory: () => Promise.resolve(transport),
    });
    return {
      async operation() {
        const web = await reserveWeb();
        const cli = await uploadProjectSource(transport, project);
        const cliZipUploadBytes = clientUploadBytes;
        const mcp = (await local.uploadSource(project)).result.source;
        const remoteSource = await remote.createSource(
          { userId, scopes: ["mcp:render"] },
          remoteFiles,
        );
        const saved = await draft.storeReadySourceArchive(
          userId,
          draftPath,
          paths,
          { oneOffDownload: false },
        );
        return { web, cli, cliZipUploadBytes, mcp, remoteSource, saved };
      },
      async finish({ web, cli, cliZipUploadBytes, mcp, remoteSource, saved }) {
        try {
          assert.equal(web.uploadRequired, false);
          assert.equal(web.sourceId, first.sourceId);
          assert.equal(cliZipUploadBytes, cli.uploadRequired ? cli.size : 0);
          assert.equal(clientUploadBytes - cliZipUploadBytes, 0);
          assert.equal(mcp.uploadRequired, false);
          assert.equal(mcp.sourceId, cli.sourceId);
          const stored = new Map();
          const reuse = {};
          for (const [producer, id] of [
            ["web", web.sourceId],
            ["cli-local-mcp", cli.sourceId],
            ["remote-mcp", remoteSource.id],
            ["draft-stream", saved.id],
          ]) {
            const row = draft.resolveOwnedSource(userId, id);
            const archive = archives[producer];
            assert.equal(row.sha256, archive.sha256, producer);
            assert.equal(row.size, archive.size, producer);
            const storedArchive = await readFile(draft.sourcePath(row));
            assert(
              storedArchive.equals(archive.bytes),
              `${producer} stored ZIP differs`,
            );
            stored.set(id, storedArchive.length);
            reuse[producer] = id === first.sourceId;
          }
          const storedSourceCount = database.raw
            .prepare("SELECT count(*) AS count FROM sources")
            .get().count;
          const storedZipBytes = [...stored.values()].reduce(
            (total, size) => total + size,
            0,
          );
          const accountedStorageBytes =
            database.jobs.storageUsageForUser(userId);
          assert.equal(storedSourceCount, stored.size);
          assert.equal(
            storedSourceCount,
            new Set(
              Object.entries(archives).map(
                ([producer, { sha256 }]) =>
                  `${producer === "draft-stream" ? "project" : "one-off"}:${sha256}`,
              ),
            ).size,
          );
          assert.equal(accountedStorageBytes, storedZipBytes);
          const result = {
            reusedFirstWebSource: reuse,
            webFirstZipUploadBytes: bytes.length,
            webRepeatZipUploadBytes: 0,
            cliZipUploadBytes,
            localMcpZipUploadBytes: 0,
            remoteMcpDirectFilesJsonBytes,
            storedSourceCount,
            storedZipBytes,
            accountedStorageBytes,
          };
          source ??= result;
          assert.deepEqual(result, source, "Source reuse changed between runs");
        } finally {
          database.close();
          await rm(storageRoot, { recursive: true });
        }
      },
    };
  });
  return { ...timings, ...source };
}
