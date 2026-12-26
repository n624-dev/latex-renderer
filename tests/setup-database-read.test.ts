import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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

const count = "SELECT COUNT(*) AS count FROM events";

// Another process must see a commit, also if the service is killed now.
function countElsewhere(path: string) {
  const other = spawnSync(
    process.execPath,
    [
      "--no-warnings",
      "-e",
      `const { DatabaseSync } = require("node:sqlite");
      process.stdout.write(String(new DatabaseSync(process.argv[1]).prepare(process.argv[2]).get().count));`,
      path,
      count,
    ],
    { encoding: "utf8" },
  );
  expect(other.stderr).toBe("");
  return other.stdout;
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

it("keeps the empty write-ahead log of an idle service", () => {
  const { path, writer } = fixture();
  writer.close();
  // A service that has started but not written yet holds an empty WAL.
  const service = new DatabaseSync(path);
  try {
    service.prepare(count).get();
    const wal = `${path}-wal`;
    const before = statSync(wal);
    expect(before.size).toBe(0);
    expect(
      readSetupDatabase(path, (db: DatabaseSync) => db.prepare(count).get()),
    ).toEqual({ count: 0 });
    expect(statSync(wal).ino).toBe(before.ino);
    service.prepare("INSERT INTO events(value) VALUES (?)").run("later");
    expect(countElsewhere(path)).toBe("1");
  } finally {
    service.close();
  }
});

it("keeps the write-ahead log of a service that starts during the read", () => {
  const { path, writer } = fixture();
  writer.close();
  const services: DatabaseSync[] = [];
  let reads = 0;
  try {
    const result = readSetupDatabase(path, (db: DatabaseSync) => {
      reads += 1;
      if (services.length === 0) {
        const service = new DatabaseSync(path);
        services.push(service);
        service.prepare(count).get();
      }
      return db.prepare(count).get();
    });
    expect(result).toEqual({ count: 0 });
    expect(reads).toBe(2);
    expect(statSync(`${path}-wal`).size).toBe(0);
    services[0]?.prepare("INSERT INTO events(value) VALUES (?)").run("later");
    expect(countElsewhere(path)).toBe("1");
  } finally {
    for (const service of services) service.close();
  }
});

it("leaves no files next to a database that no service has open", () => {
  const { path, writer } = fixture();
  writer.prepare("INSERT INTO events(value) VALUES (?)").run("committed");
  writer.close();
  expect(
    readSetupDatabase(path, (db: DatabaseSync) => db.prepare(count).get()),
  ).toEqual({ count: 1 });
  expect(readdirSync(dirname(path))).toEqual(["renderer.sqlite3"]);
});

it("reads commits that remain only in the write-ahead log", () => {
  const { path, writer } = fixture();
  const copy = join(dirname(path), "copy.sqlite3");
  try {
    writer.prepare("INSERT INTO events(value) VALUES (?)").run("committed");
    // The state after a crash, without the shared index.
    copyFileSync(path, copy);
    copyFileSync(`${path}-wal`, `${copy}-wal`);
  } finally {
    writer.close();
  }
  expect(
    readSetupDatabase(copy, (db: DatabaseSync) => db.prepare(count).get()),
  ).toEqual({ count: 1 });
  expect(statSync(`${copy}-wal`).size).toBeGreaterThan(0);
});

it("waits for another process that briefly holds the database locked", async () => {
  const { path, writer } = fixture();
  writer.close();
  const child = spawn(
    process.execPath,
    [
      "--no-warnings",
      "-e",
      `const { DatabaseSync } = require("node:sqlite");
      const db = new DatabaseSync(process.argv[1]);
      db.prepare(process.argv[2]).get();
      db.exec("PRAGMA locking_mode=EXCLUSIVE; INSERT INTO events(value) VALUES ('locked')");
      process.stdout.write("locked");
      setTimeout(() => {
        require("node:fs").writeFileSync(process.argv[1] + ".released", "");
        db.exec("PRAGMA locking_mode=NORMAL; SELECT 1 FROM events");
      }, 700);
      process.stdin.on("end", () => db.close()).resume();`,
      path,
      count,
    ],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  const exited = once(child, "exit");
  try {
    await once(child.stdout, "data");
    expect(
      readSetupDatabase(path, (db: DatabaseSync) => db.prepare(count).get()),
    ).toEqual({ count: 1 });
    // The read can only finish after the other process has let go.
    expect(existsSync(`${path}.released`)).toBe(true);
  } finally {
    child.stdin.end();
    await exited;
  }
});
