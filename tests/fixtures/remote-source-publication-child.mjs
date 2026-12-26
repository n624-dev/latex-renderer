import fs, { writeSync } from "node:fs";
import filesystem from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join, relative, sep } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { DEFAULT_RESOURCE_LIMITS } from "@latex-renderer/shared";

const [storage, sourceId, action, mode, phase] = process.argv.slice(2);
const sources = join(storage, "sources");
const directory = join(sources, sourceId);
const archive = join(directory, "source.zip");
const chunks = join(directory, ".chunks");
const intake = join(storage, ".zip-intake");
const inSources = (path) => path === sources || path.startsWith(`${sources}/`);
if (["split-volume", "destination-space", "recovery-space"].includes(phase)) {
  await filesystem.mkdir(sources, { recursive: true });
  const { stat, statfs, rename } = filesystem;
  filesystem.stat = async (path, options) => {
    const result = await stat(path, options);
    if (options?.bigint && inSources(path)) result.dev += 1n;
    return result;
  };
  filesystem.statfs = async (path, options) => {
    const result = await statfs(path, options);
    if (phase !== "split-volume" && inSources(path)) result.bavail = 0n;
    if (phase === "recovery-space" && path === intake) {
      const limits = DEFAULT_RESOURCE_LIMITS;
      const inodes =
        2 + Math.min(limits.maxFileCount, limits.maxZipEntries) * 10;
      result.bavail =
        BigInt(limits.maxExtractedBytes) / result.bsize + BigInt(2 * inodes);
    }
    return result;
  };
  filesystem.rename = async (from, to) => {
    checkRenameVolume(from, to);
    await rename(from, to);
  };
}
if (phase === "small-source-space") {
  const { statfs } = filesystem;
  filesystem.statfs = async (path, options) => {
    const result = await statfs(path, options);
    if (path === intake) result.bavail = 1024n ** 2n / result.bsize;
    return result;
  };
}

function checkRenameVolume(from, to) {
  if (phase === "split-volume" && inSources(from) !== inSources(to))
    throw Object.assign(new Error("Rename crossed volumes"), { code: "EXDEV" });
}

function injectError(at) {
  const message = `Injected ${at} EIO`;
  writeSync(2, `${message}\n`);
  throw Object.assign(new Error(message), { code: "EIO" });
}

function fail(at) {
  if (at === phase && mode === "error") injectError(at);
}

function stop(at) {
  if (at !== phase || mode !== "stop") return;
  writeSync(2, `Stopped at ${at}\n`);
  process.kill(process.pid, "SIGKILL");
}

const open = filesystem.open;
let chunksRemoved = false;
const stagedDirectories = [];
let beginSyncs = 0;
let batchSyncs = 0;
let batchStagingFailed = false;
let rollbackSyncFailed = false;
filesystem.open = async (path, ...args) => {
  const handle = await open(path, ...args);
  if (action === "batch" && !batchStagingFailed && dirname(path) === sources)
    stagedDirectories.push(path);
  const [slot, workspace, entry] = relative(intake, path).split(sep);
  const inIntakeWorkspace = /^\d+$/.test(slot) && workspace === "work";
  if (
    inIntakeWorkspace &&
    entry === "inspection" &&
    path.endsWith(`${sep}main.tex`)
  ) {
    const createWriteStream = handle.createWriteStream.bind(handle);
    handle.createWriteStream = (options) => {
      const stream = createWriteStream(options);
      stream.once("finish", () => stop("extraction"));
      return stream;
    };
  }
  let at;
  if (path.startsWith(`${archive}.finalizing-remote-mcp:`)) {
    at = "file-sync";
    const writeFile = handle.writeFile.bind(handle);
    handle.writeFile = async (bytes) => {
      fail("write");
      await writeFile(bytes);
      stop("write");
    };
  } else if (path === archive) {
    at = "retry-file-sync";
  } else if (path === storage && (action !== "begin" || ++beginSyncs === 1)) {
    at = "directory-sync";
  } else if (path === directory && chunksRemoved) {
    at = "chunk-removal-sync";
  }
  if (at !== undefined || (action === "batch" && path === sources)) {
    const sync = handle.sync.bind(handle);
    handle.sync = async () => {
      if (action === "batch" && path === storage && ++batchSyncs === 2) {
        batchStagingFailed = true;
        injectError("batch-staging-sync");
      }
      if (
        action === "batch" &&
        path === sources &&
        batchStagingFailed &&
        phase === "rollback-sync" &&
        !rollbackSyncFailed
      ) {
        rollbackSyncFailed = true;
        injectError("rollback-sync");
      }
      fail(at);
      await sync();
      stop(at);
    };
  }
  return handle;
};

const renameSync = fs.renameSync;
fs.renameSync = (from, to) => {
  checkRenameVolume(from, to);
  if (to !== archive) return renameSync(from, to);
  fail("rename");
  renameSync(from, to);
  stop("rename");
};

const rm = filesystem.rm;
filesystem.rm = async (path, options) => {
  if (action === "batch" && path === stagedDirectories[0])
    fail("rollback-removal");
  await rm(path, options);
  if (path === chunks) chunksRemoved = true;
};

const exec = DatabaseSync.prototype.exec;
DatabaseSync.prototype.exec = function (sql) {
  const publishing =
    sql === "COMMIT" &&
    this.prepare("SELECT status FROM sources WHERE id=?").get(sourceId)
      ?.status === "ready";
  if (publishing) {
    fail("commit");
    stop("commit");
  }
  exec.call(this, sql);
  if (publishing) stop("committed");
};
syncBuiltinESMExports();

const { RendererDatabase } = await import("@latex-renderer/database");
const { RemoteRenderService } =
  await import("../../packages/remote-mcp-core/src/remote-render-service.ts");
const database = new RendererDatabase(join(storage, "renderer.sqlite3"));
try {
  const service = new RemoteRenderService(
    database,
    storage,
    "renderer:test",
    "https://latex.example.com",
  );
  const identity = { userId: "user_test", scopes: ["mcp:render"] };
  const result =
    action === "begin"
      ? await service.beginSourceUpload(identity, 4, "0".repeat(64))
      : action === "batch"
        ? await service.beginNativeAttachmentBatch(identity, [
            { expectedBytes: 4, sha256: "1".repeat(64) },
            { expectedBytes: 5, sha256: "2".repeat(64) },
          ])
        : action === "direct"
          ? await service.createSource(
              identity,
              phase === "small-source-space"
                ? [
                    { path: "main.tex", text: "Direct" },
                    {
                      path: "資料/画像.png",
                      base64: randomBytes(64 * 1024 + 1).toString("base64"),
                    },
                  ]
                : [{ path: "main.tex", text: "Direct" }],
            )
          : action === "inline"
            ? await service.createRender(identity, { inlineSource: "Inline" })
            : await service.finalizeSourceUpload(identity, sourceId);
  process.stdout.write(JSON.stringify(result));
} finally {
  database.close();
}
