import {
  mkdir,
  mkdtemp,
  open,
  rename,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import {
  syncArtifactTree,
  syncDirectory,
  syncFile,
  syncPublishedAncestors,
  syncRemovedAncestors,
} from "../scripts/durable-storage.mjs";

const [parent, count = "200"] = process.argv.slice(2);
const samples = Number(count);
if (!parent || !Number.isSafeInteger(samples) || samples < 1 || samples > 1_000)
  throw new Error(
    "Usage: node deploy/ci/storage-barrier-benchmark.mjs SCRATCH_PARENT [SAMPLES=200]",
  );

const warmup = 20;
const sourceBytes = Buffer.alloc(1024 ** 2, 0x5a);
const artifactBytes = Buffer.alloc(64 * 1024, 0x5a);
const pageBytes = Buffer.alloc(16 * 1024, 0x5a);
const metadataBytes = Buffer.alloc(4 * 1024, 0x5a);
const artifactFiles = Array.from({ length: 16 }, (_, i) => `files/${i}.bin`);
const pageFiles = Array.from({ length: 200 }, (_, i) => `files/${i}.svg`);

async function publishSource(root, durable) {
  const archive = join(root, "sources", "source", "source.zip");
  const temporary = `${archive}.tmp`;
  await mkdir(dirname(archive), { recursive: true });
  await writeFile(temporary, sourceBytes);
  if (durable) await syncFile(temporary);
  await rename(temporary, archive);
  if (durable) await syncPublishedAncestors(archive, root);
}

async function publishArtifacts(
  root,
  durable,
  files = artifactFiles,
  bytes = artifactBytes,
) {
  const job = join(root, "jobs", "job");
  const attempt = join(job, "attempts", "1");
  const candidate = join(attempt, "output");
  const output = join(job, "outputs", "1");
  await mkdir(join(candidate, "files"), { recursive: true });
  for (const file of files) await writeFile(join(candidate, file), bytes);
  if (durable) await syncArtifactTree(candidate, files);
  await mkdir(dirname(output));
  await rename(candidate, output);
  if (durable) await syncPublishedAncestors(output, root);
  await rm(attempt, { recursive: true });
  if (durable) await syncDirectory(dirname(attempt));
}

async function removeJob(root, durable) {
  const job = join(root, "jobs", "job");
  await rm(job, { recursive: true });
  if (durable) await syncRemovedAncestors(job, root);
}

async function replaceMetadata(path, durable) {
  const temporary = `${path}.part`;
  const handle = await open(temporary, "wx", 0o640);
  try {
    await handle.writeFile(metadataBytes);
    await handle.chmod(0o640);
    if (durable) await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temporary, path);
  if (durable) await syncDirectory(dirname(path));
}

async function activateRuntime(root, durable) {
  const journal = join(root, "state", "activation-journal.json");
  await replaceMetadata(journal, durable);
  await replaceMetadata(join(root, "config", "renderer.env"), durable);
  await replaceMetadata(join(root, "state", "state.json"), durable);
  await unlink(journal);
  if (durable) await syncDirectory(dirname(journal));
}

function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const percentile = (q) =>
    Number(sorted[Math.ceil(sorted.length * q) - 1].toFixed(3));
  return { p50Ms: percentile(0.5), p95Ms: percentile(0.95) };
}

async function compare(first, second, measure, samples) {
  const timings = { [first]: [], [second]: [] };
  for (let i = 0; i < samples + warmup; i++) {
    for (const mode of i % 2 === 0 ? [first, second] : [second, first]) {
      const elapsed = await measure(mode);
      if (i >= warmup) timings[mode].push(elapsed);
    }
  }
  return Object.fromEntries(
    Object.entries(timings).map(([mode, values]) => [mode, stats(values)]),
  );
}

async function measureFiles(
  scratch,
  operation,
  prepare = async () => {},
  count = samples,
) {
  return compare(
    "withoutSync",
    "withSync",
    async (mode) => {
      const root = await mkdtemp(join(scratch, "trial-"));
      try {
        await prepare(root);
        const start = performance.now();
        await operation(root, mode === "withSync");
        return performance.now() - start;
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
    count,
  );
}

async function measureCommits(scratch) {
  const databases = new Map();
  try {
    for (const [mode, synchronous] of [
      ["normal", 1],
      ["full", 2],
    ]) {
      const db = new DatabaseSync(join(scratch, `${mode}.sqlite3`));
      databases.set(mode, db);
      db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=${synchronous};
        PRAGMA wal_autocheckpoint=0; CREATE TABLE publication (bytes INTEGER);`);
      if (
        db.prepare("PRAGMA journal_mode").get().journal_mode !== "wal" ||
        db.prepare("PRAGMA synchronous").get().synchronous !== synchronous
      )
        throw new Error(
          `Could not configure the scratch WAL database for ${mode}`,
        );
    }
    const statements = new Map(
      [...databases].map(([mode, db]) => [
        mode,
        db.prepare("INSERT INTO publication VALUES (1048576)"),
      ]),
    );
    return await compare(
      "normal",
      "full",
      (mode) => {
        const start = performance.now();
        statements.get(mode).run();
        return performance.now() - start;
      },
      samples,
    );
  } finally {
    for (const db of databases.values()) db.close();
  }
}

const scratch = await mkdtemp(join(resolve(parent), "storage-barriers-"));
try {
  const source = await measureFiles(scratch, publishSource);
  const artifacts = await measureFiles(scratch, (root, durable) =>
    publishArtifacts(root, durable),
  );
  // Large SVG and preview sets take longer, so sample them less often.
  const pages = await measureFiles(
    scratch,
    (root, durable) => publishArtifacts(root, durable, pageFiles, pageBytes),
    undefined,
    Math.ceil(samples / 10),
  );
  const removal = await measureFiles(scratch, removeJob, (root) =>
    publishArtifacts(root, true),
  );
  const runtime = await measureFiles(scratch, activateRuntime, async (root) => {
    await mkdir(join(root, "config"));
    await mkdir(join(root, "state"));
    await replaceMetadata(join(root, "config", "renderer.env"), true);
    await replaceMetadata(join(root, "state", "state.json"), true);
  });
  const sqlite = await measureCommits(scratch);
  console.log(
    JSON.stringify(
      {
        node: process.version,
        sqliteVersion: process.versions.sqlite,
        samples,
        warmup,
        source,
        artifacts,
        pages,
        removal,
        runtime,
        sqlite,
      },
      null,
      2,
    ),
  );
} finally {
  await rm(scratch, { recursive: true, force: true });
}
