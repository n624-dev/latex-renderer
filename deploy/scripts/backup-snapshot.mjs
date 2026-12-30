import { setImmediate } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";

const [, , source, snapshot] = process.argv;
const database = new DatabaseSync(source, { readOnly: true });
try {
  // The parent budgets for the output database and its journal header.
  // Keep any other SQLite scratch data off the staging filesystem.
  database.exec("PRAGMA busy_timeout=30000; PRAGMA temp_store=MEMORY");
  // Node may ignore SIGXFSZ by default and SQLite then reports only IOERR.
  // A synchronous VACUUM cannot dispatch the signal callback until it returns.
  let limitReached = false;
  const onLimit = () => {
    limitReached = true;
  };
  process.on("SIGXFSZ", onLimit);
  try {
    database.prepare("VACUUM INTO ?").run(snapshot);
  } catch (error) {
    if (error.code !== "ERR_SQLITE_ERROR" || (error.errcode & 255) !== 10)
      throw error;
    // Allow a full poll phase for the queued signal before reporting failure.
    await setImmediate();
    await setImmediate();
    if (!limitReached) throw error;
    process.exitCode = 74;
  } finally {
    process.off("SIGXFSZ", onLimit);
  }
} finally {
  database.close();
}
