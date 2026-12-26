import fs from "node:fs";
import filesystem from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { basename, dirname, join } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { Buffer } from "node:buffer";

const [archive, sourceId, jobId, ticket, mode, phase] = process.argv.slice(2);
const storageRoot = process.env.STORAGE_ROOT;
const destinationRoot = join(storageRoot, sourceId ? "sources" : "jobs");
const isDestination = (path) =>
  path === destinationRoot || path.startsWith(`${destinationRoot}/`);
if (phase === "split-volume" || phase === "destination-space") {
  await filesystem.mkdir(destinationRoot, { recursive: true });
  const { stat, statfs } = filesystem;
  filesystem.stat = async (path, options) => {
    const result = await stat(path, options);
    if (options?.bigint && isDestination(path)) result.dev += 1n;
    return result;
  };
  filesystem.statfs = async (path, options) => {
    const result = await statfs(path, options);
    if (phase === "destination-space" && isDestination(path))
      result.bavail = 0n;
    return result;
  };
}
const ioError = (at) => {
  const message = `Injected ${at} failure`;
  fs.writeSync(2, `${message}\n`);
  return Object.assign(new Error(message), { code: "EIO" });
};
const fail = (at) => {
  if (mode === "error" && phase === at) throw ioError(at);
};
const stop = (at) => {
  if (mode === "stop" && phase === at) {
    fs.writeSync(2, `Stopped at ${at}\n`);
    process.kill(process.pid, "SIGKILL");
  }
};

const mkdir = filesystem.mkdir;
filesystem.mkdir = async (path, options) => {
  const result = await mkdir(path, options);
  if (isDestination(path)) fail("mkdir");
  return result;
};

const createWriteStream = fs.createWriteStream;
fs.createWriteStream = (path, options) => {
  if (phase !== "write" || !path.endsWith(".tmp"))
    return createWriteStream(path, options);
  return createWriteStream(path, {
    ...options,
    fs: {
      open: fs.open,
      close: fs.close,
      write(fd, buffer, offset, length, position, done) {
        fs.write(
          fd,
          buffer,
          offset,
          Math.ceil(length / 2),
          position,
          (error) => {
            if (error) return done(error);
            stop("write");
            done(ioError("write"));
          },
        );
      },
    },
  });
};
const open = filesystem.open;
filesystem.open = async (path, flags, permissions) => {
  const handle = await open(path, flags, permissions);
  const at = path.endsWith(".tmp")
    ? "file-sync"
    : path === storageRoot
      ? "directory-sync"
      : undefined;
  if (at !== undefined) {
    const sync = handle.sync.bind(handle);
    handle.sync = async () => {
      fail(at);
      await sync();
      stop(at);
    };
  }
  return handle;
};
const renameSync = fs.renameSync;
fs.renameSync = (from, to) => {
  if (basename(to) !== "source.zip") return renameSync(from, to);
  if (phase === "split-volume" && dirname(from) !== dirname(to))
    throw Object.assign(new Error("Rename crossed volumes"), { code: "EXDEV" });
  fail("rename");
  renameSync(from, to);
  stop("rename");
};
let committed = false;
const rm = filesystem.rm;
filesystem.rm = async (path, options) => {
  if (committed && basename(path) === "work") fail("workspace-removal");
  return rm(path, options);
};
const exec = DatabaseSync.prototype.exec;
DatabaseSync.prototype.exec = function (sql) {
  const publishing =
    sql === "COMMIT" &&
    (sourceId
      ? this.prepare("SELECT status FROM sources WHERE id=?").get(sourceId)
          ?.status === "ready"
      : this.prepare("SELECT status FROM jobs WHERE id=?").get(jobId)
          ?.status === "queued");
  if (publishing) {
    fail("commit");
    stop("commit");
  }
  exec.call(this, sql);
  if (publishing) {
    committed = true;
    stop("committed");
  }
};
syncBuiltinESMExports();

const { RendererDatabase } = await import("@latex-renderer/database");
const { TicketService } = await import("@latex-renderer/ticket");
const { createRendererApp } =
  await import("../../apps/renderer-api/src/app.ts");
const database = new RendererDatabase(process.env.DATABASE_PATH);
try {
  const app = createRendererApp({
    database,
    tickets: new TicketService(
      database,
      "latex-renderer",
      "latex-render",
      {
        kid: "v1",
        secret: Buffer.alloc(32, 7),
      },
      [],
    ),
    storageRoot,
    maxUploadBytes: 20 * 1024 * 1024,
    minFreeStorageBytes: 1,
    artifactRetentionHours: 24,
  });
  const bytes = await filesystem.readFile(archive);
  const response = await app.request(
    jobId
      ? `/api/v1/jobs/${jobId}/source`
      : `/api/v1/sources/${sourceId}/content`,
    {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${ticket}`,
        "Content-Type": "application/zip",
        "Content-Length": String(bytes.length),
      },
      body: bytes,
    },
  );
  process.stdout.write(
    JSON.stringify({
      status: response.status,
      headers: [...response.headers],
      body: response.body === null ? null : await response.text(),
    }),
  );
} finally {
  database.close();
}
