import { chmodSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";
import { readSetupDatabase } from "../deploy/scripts/server-setup-state.mjs";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "setup-database-read-"));
  roots.push(root);
  const path = join(root, "renderer.sqlite3");
  const writer = new DatabaseSync(path);
  writer.exec(
    "PRAGMA journal_mode=WAL; CREATE TABLE events(id INTEGER PRIMARY KEY, value TEXT)",
  );
  return { path, writer };
}

it("retries past a short burst of commits and returns a consistent read", () => {
  const { path, writer } = fixture();
  let reads = 0;
  try {
    const result = readSetupDatabase(path, (db: DatabaseSync) => {
      reads += 1;
      // Five commits land while the reader is open, as services do during setup.
      if (reads <= 5)
        writer
          .prepare("INSERT INTO events(value) VALUES (?)")
          .run(`burst ${reads}`);
      return db.prepare("SELECT COUNT(*) AS count FROM events").get();
    });
    expect(reads).toBe(6);
    expect(result).toEqual({ count: 5 });
  } finally {
    writer.close();
  }
});

it("still refuses a database that keeps changing during every read", () => {
  const { path, writer } = fixture();
  let reads = 0;
  try {
    expect(() =>
      readSetupDatabase(path, () => {
        reads += 1;
        writer
          .prepare("INSERT INTO events(value) VALUES (?)")
          .run(`change ${reads}`);
        return null;
      }),
    ).toThrow("Setup database changed during inspection");
    expect(reads).toBeGreaterThan(3);
    expect(reads).toBeLessThanOrEqual(12);
  } finally {
    writer.close();
  }
});

it("ignores metadata-only WAL updates such as an owner or mode reset", () => {
  const { path, writer } = fixture();
  let reads = 0;
  try {
    writer.prepare("INSERT INTO events(value) VALUES (?)").run("committed");
    const wal = `${path}-wal`;
    const mode = statSync(wal).mode & 0o7777;
    const result = readSetupDatabase(path, (db: DatabaseSync) => {
      reads += 1;
      // SQLite running as root fchowns the WAL on open; this changes only ctime.
      chmodSync(wal, mode);
      return db.prepare("SELECT COUNT(*) AS count FROM events").get();
    });
    expect(reads).toBe(1);
    expect(result).toEqual({ count: 1 });
  } finally {
    writer.close();
  }
});
