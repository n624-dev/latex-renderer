import filesystem from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";

const [jobId, mode, phase] = process.argv.slice(2);
const storageRoot = process.env.STORAGE_ROOT;
const jobRoot = join(storageRoot, "jobs", jobId);
const candidate = join(jobRoot, "attempts", "1", "output");
const output = join(jobRoot, "outputs", "1");
const ioError = () =>
  Object.assign(new Error(`Injected ${phase} failure`), { code: "EIO" });
function fault(at, when) {
  if (phase !== at || mode !== when) return;
  if (mode === "stop") process.kill(process.pid, "SIGKILL");
  throw ioError();
}

const copyFile = filesystem.copyFile;
filesystem.copyFile = async (from, to, flags) => {
  if (phase !== "write" || to !== join(candidate, "result.pdf"))
    return copyFile(from, to, flags);
  const bytes = await filesystem.readFile(from);
  await filesystem.writeFile(to, bytes.subarray(0, 5), { flag: "wx" });
  fault("write", mode);
};
const open = filesystem.open;
filesystem.open = async (path, flags, permissions) => {
  const handle = await open(path, flags, permissions);
  const at =
    path === join(candidate, "result.pdf")
      ? "file-sync"
      : path === storageRoot
        ? "directory-sync"
        : undefined;
  if (phase === at) {
    const sync = handle.sync.bind(handle);
    handle.sync = async () => {
      fault(at, "error");
      await sync();
      fault(at, "stop");
    };
  }
  return handle;
};
const rename = filesystem.rename;
filesystem.rename = async (from, to) => {
  if (from !== candidate || to !== output) return rename(from, to);
  fault("rename", "error");
  await rename(from, to);
  fault("rename", "stop");
};
const exec = DatabaseSync.prototype.exec;
DatabaseSync.prototype.exec = function (sql) {
  const publishing =
    sql === "COMMIT" &&
    this.prepare("SELECT status FROM jobs WHERE id=?").get(jobId)?.status ===
      "succeeded";
  if (publishing) {
    fault("commit", "error");
    fault("commit", "stop");
  }
  exec.call(this, sql);
  if (publishing) fault("committed", "stop");
};
syncBuiltinESMExports();

const { RendererDatabase } = await import("@latex-renderer/database");
const { loadWorkerConfig } =
  await import("../../apps/renderer-worker/src/config.ts");
const { processJob } =
  await import("../../apps/renderer-worker/src/job-processor.ts");
const config = loadWorkerConfig();
const database = new RendererDatabase(config.databasePath);
try {
  const job = database.worker.claimNext(
    config.workerId,
    new Date().toISOString(),
    new Date(Date.now() + 30_000).toISOString(),
  );
  if (job?.id !== jobId) throw new Error("Missing claimed fixture job");
  await processJob(database, config, job);
} catch (error) {
  if (error.code !== "EIO" || error.message !== ioError().message) throw error;
  process.stdout.write(error.message);
  process.exitCode = 1;
} finally {
  database.close();
}
