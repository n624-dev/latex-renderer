import { writeSync } from "node:fs";
import filesystem from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";

const [jobId, mode, phase, kind, targetJson] = process.argv.slice(2);
const storageRoot = process.env.STORAGE_ROOT;
const { candidate, output, relativePath, inspectionId } =
  JSON.parse(targetJson);
const reportCandidate = (path) =>
  typeof path === "string" &&
  dirname(path) === candidate &&
  /\/report_[a-f0-9]{32}\.json$/.test(path);
const isCandidateFile = (path) =>
  kind === "inspection"
    ? reportCandidate(path)
    : path === join(candidate, relativePath);
const ioMessage = `Injected ${phase} failure`;
function fault(at, when) {
  if (phase !== at || mode !== when) return;
  if (mode === "stop") {
    writeSync(1, `Stopped at ${phase}`);
    process.kill(process.pid, "SIGKILL");
  }
  writeSync(1, ioMessage);
  throw Object.assign(new Error(ioMessage), { code: "EIO" });
}

const copyFile = filesystem.copyFile;
const writeFile = filesystem.writeFile;
filesystem.copyFile = async (from, to, flags) => {
  if (phase !== "write" || !isCandidateFile(to))
    return copyFile(from, to, flags);
  const bytes = await filesystem.readFile(from);
  await writeFile(to, bytes.subarray(0, 5), { flag: "wx" });
  fault("write", mode);
};
filesystem.writeFile = async (path, data, options) => {
  if (phase !== "write" || kind !== "inspection" || !reportCandidate(path))
    return writeFile(path, data, options);
  await writeFile(path, data.slice(0, 5), options);
  fault("write", mode);
};
let renamed = false;
const open = filesystem.open;
filesystem.open = async (path, flags, permissions) => {
  const handle = await open(path, flags, permissions);
  const at = isCandidateFile(path)
    ? "file-sync"
    : path === storageRoot && renamed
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
  if (to !== output) return rename(from, to);
  fault("rename", "error");
  await rename(from, to);
  renamed = true;
  fault("rename", "stop");
};
const exec = DatabaseSync.prototype.exec;
DatabaseSync.prototype.exec = function (sql) {
  const publishing =
    sql === "COMMIT" &&
    (kind === "inspection"
      ? this.prepare("SELECT status FROM pdf_inspections WHERE id=?").get(
          inspectionId,
        )?.status === "ready"
      : kind === "preview"
        ? this.prepare(
            "SELECT status FROM job_preview_requests WHERE job_id=? AND page=2",
          ).get(jobId)?.status === "succeeded"
        : this.prepare("SELECT status FROM jobs WHERE id=?").get(jobId)
            ?.status === "succeeded");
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
const config = loadWorkerConfig();
const database = new RendererDatabase(config.databasePath);
if (mode === "error" && phase === "committed") {
  const transaction = database.transaction.bind(database);
  database.transaction = (work) => {
    const result = transaction(work);
    if (database.jobs.get(jobId)?.status === "succeeded")
      fault("committed", "error");
    return result;
  };
}
const now = new Date().toISOString();
try {
  if (kind === "preview") {
    const { processPreview } =
      await import("../../apps/renderer-worker/src/preview-processor.ts");
    const request = database.transaction(() =>
      database.previews.claim(config.workerId, now),
    );
    if (request?.job_id !== jobId || request.page !== 2)
      throw new Error("Missing claimed fixture preview");
    await processPreview(database, config, request);
  } else if (kind === "inspection") {
    const { processPdfInspection } =
      await import("../../apps/renderer-worker/src/pdf-inspection.ts");
    const request = database.transaction(() =>
      database.pdfInspections.claim(config.workerId, now),
    );
    if (request?.id !== inspectionId)
      throw new Error("Missing claimed fixture inspection");
    await processPdfInspection(database, config, request);
  } else {
    const { processJob } =
      await import("../../apps/renderer-worker/src/job-processor.ts");
    const job = database.worker.claimNext(
      config.workerId,
      now,
      new Date(Date.now() + 30_000).toISOString(),
    );
    if (job?.id !== jobId) throw new Error("Missing claimed fixture job");
    await processJob(database, config, job);
  }
} catch (error) {
  if (error.code !== "EIO" || error.message !== ioMessage) throw error;
  process.exitCode = 1;
} finally {
  database.close();
}
