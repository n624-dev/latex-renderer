import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { RendererDatabase } from "@latex-renderer/database";

const [root, service] = process.argv.slice(2);
const path = join(root, "renderer.sqlite3");
const database = new RendererDatabase(path);
const db = database.raw;
const sleep = new Int32Array(new SharedArrayBuffer(4));

function signal(name) {
  writeFileSync(join(root, name), "");
}

function waitFor(name) {
  const deadline = Date.now() + 8000;
  while (!existsSync(join(root, name))) {
    assert.ok(
      Date.now() < deadline,
      `${service} timed out waiting for ${name}`,
    );
    Atomics.wait(sleep, 0, 0, 10);
  }
}

try {
  const exec = db.exec.bind(db);
  let firstLock = true;
  db.exec = (sql) => {
    if (firstLock && sql === "BEGIN IMMEDIATE") {
      firstLock = false;
      if (service === "admin-api") waitFor("worker-at-first-lock");
      if (service === "worker") {
        signal("worker-at-first-lock");
        waitFor("admin-holds-write-lock");
        // Probe the OS lock with no busy timeout, then let the real migrator
        // make its normal attempt with the configured timeout.
        const probe = new DatabaseSync(path);
        try {
          assert.throws(() => probe.exec(sql), { errcode: 5 }); // SQLITE_BUSY
        } finally {
          probe.close();
        }
        signal("worker-observed-lock");
      }
      exec(sql);
      if (service === "admin-api") {
        // The peer must see the lock before the migrator reads its markers
        // or executes its first migration statement.
        signal("admin-holds-write-lock");
        waitFor("worker-observed-lock");
      }
      return;
    }
    if (service === "interrupted" && sql === "COMMIT") {
      assert.ok(db.isTransaction, "002 wrote its marker outside a transaction");
      assert.ok(
        db.prepare("SELECT 1 FROM schema_migrations WHERE version=2").get(),
      );
      signal("002-before-commit");
      process.kill(process.pid, "SIGKILL");
    }
    exec(sql);
  };

  db.function("migration_service", () => service);
  db.exec(`
    CREATE TEMP TRIGGER observe_migration BEFORE INSERT ON main.schema_migrations
    WHEN NEW.version > 1
    BEGIN
      INSERT INTO migration_applications VALUES (NEW.version, migration_service());
    END;
  `);
  database.migrate();
} finally {
  database.close();
}
