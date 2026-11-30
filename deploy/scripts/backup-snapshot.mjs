import { DatabaseSync } from "node:sqlite";

const [, , source, snapshot] = process.argv;
const database = new DatabaseSync(source, { readOnly: true });
try {
  // The parent budgets for the output database and its journal header.
  // Keep any other SQLite scratch data off the staging filesystem.
  database.exec("PRAGMA busy_timeout=30000; PRAGMA temp_store=MEMORY");
  database.prepare("VACUUM INTO ?").run(snapshot);
} finally {
  database.close();
}
