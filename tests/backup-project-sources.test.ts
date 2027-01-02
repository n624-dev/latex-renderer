import { createHash } from "node:crypto";
import { execFile, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiKeyService, type AccessJwtVerifier } from "@latex-renderer/auth";
import {
  artifactStoragePath,
  assertRenderAdmission,
  ProjectDocumentState,
  ProjectOperations,
  ProjectOutputRetention,
  RendererDatabase,
} from "@latex-renderer/database";
import { DEFAULT_RESOURCE_LIMITS } from "@latex-renderer/shared";
import { TicketService } from "@latex-renderer/ticket";
import { readZipBytes } from "./fixtures/zip-text-files.mjs";
import { readableBackupPath } from "./fixtures/readable-backup.js";
import { createAdminApp } from "../apps/admin-api/src/app.js";
import { createInternalApp } from "../apps/internal-api/src/app.js";
import { createRendererApp } from "../apps/renderer-api/src/app.js";
import { loadWorkerConfig } from "../apps/renderer-worker/src/config.js";
import { processPreview } from "../apps/renderer-worker/src/preview-processor.js";
import * as rendererStage from "../apps/renderer-worker/src/renderer-stage.js";
import { createRemoteMcpHandler } from "../apps/remote-mcp/src/mcp.js";
import {
  claimUnprotectedSources,
  protectBackupSources,
  withBackupLeaseState,
} from "../deploy/scripts/backup-source-protection.mjs";
import {
  applyBackupRetention,
  backupRetentionPreviewToken,
  backupRetentionSettingKey,
  readVerificationReceipt,
  runPostBackupRetention,
} from "../deploy/scripts/backup-retention.mjs";
import {
  backupRecords,
  readWorkRecords,
  saveWorkRecord,
} from "../deploy/scripts/management-work.mjs";
import { gatewayRoute } from "../packages/gateway-core/src/index.js";
import { RemoteRenderService } from "../packages/remote-mcp-core/src/index.js";
import { RendererFontStore } from "../packages/renderer-core/src/font-store.js";
import { applyMigrationsThrough } from "./fixtures/database-migrations.js";
import { previewPng } from "./fixtures/preview-png.js";
import { legacyTestBrowserAuth } from "./helpers/browser-auth.js";
import {
  blob,
  registration,
  unpackedRegistration,
} from "./helpers/font-evidence.js";
import { fontGeneration } from "./fixtures/font-generation.js";
import { fontDeclaration, fontFile } from "./helpers/fonts.js";

const roots: string[] = [];
const backupActor = {
  userId: "user_backup_owner",
  type: "user",
  id: "user_backup_owner",
};
const svgManifest = JSON.stringify({
  objects: [{ artifact: "svg/objects/math-000001.svg" }],
});
const ageAvailable = ["age", "age-keygen"].every(
  (command) =>
    spawnSync(command, ["--version"], { stdio: "ignore" }).status === 0,
);
// These systemd host scripts intentionally use Linux descriptor-relative opens.
const linuxDescriptorAccess =
  process.platform === "linux" && existsSync("/proc/self/fd");
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

it.skipIf(!linuxDescriptorAccess || !ageAvailable).each(["idle", "writer"])(
  "backs up a WAL database from a read-only directory after last close (%s)",
  (scenario) => {
    const fixture = backupFixture();
    const result = spawnSync(
      "/usr/bin/python3",
      [
        "-I",
        "-B",
        "-S",
        "tests/fixtures/restricted-backup.py",
        process.execPath,
        scenario,
      ],
      {
        env: backupEnvironment(fixture, { TMPDIR: join(fixture.root, "tmp") }),
        encoding: "utf8",
        timeout: 35_000,
      },
    );
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    const { uid, gid } = statSync(fixture.databasePath);
    for (const suffix of ["-wal", "-shm"]) {
      const file = statSync(fixture.databasePath + suffix);
      expect(file).toMatchObject({ uid, gid });
      expect(file.mode & 0o777).toBe(0o660);
    }
    const snapshot = new DatabaseSync(
      join(decryptBackup(fixture), "renderer.sqlite3"),
    );
    try {
      expect(
        snapshot.prepare("PRAGMA integrity_check").get()?.integrity_check,
      ).toBe("ok");
      if (scenario === "writer")
        expect(snapshot.prepare("SELECT value FROM generations").all()).toEqual(
          [{ value: 1 }, { value: 1 }],
        );
    } finally {
      snapshot.close();
    }
    // The application can resume writes with the files the reader left behind.
    const application = new DatabaseSync(fixture.databasePath);
    application.exec("CREATE TABLE resumed(id INTEGER)");
    application.close();
  },
  40_000,
);

describe("backup capacity preflight", () => {
  it.each([
    {
      filesystem: "temporary",
      temporaryMiB: 12,
      destinationMiB: 32,
      reserveMiB: 12,
    },
    {
      filesystem: "destination",
      temporaryMiB: 32,
      destinationMiB: 12,
      reserveMiB: 12,
    },
    {
      filesystem: "shared",
      temporaryMiB: 20,
      destinationMiB: 20,
      reserveMiB: 20,
    },
  ])(
    "adds the configured reserve on the $filesystem filesystem",
    (capacity) => {
      const fixture = backupFixture({ generateAgeKeys: false });
      const profile = join(fixture.root, "renderer.env");
      const temporaryReserve =
        capacity.filesystem === "temporary" ? capacity.reserveMiB : 1;
      const reserve = capacity.reserveMiB * 1024 ** 2;
      writeFileSync(
        profile,
        [
          `BACKUP_TEMPORARY_RESERVE_BYTES=${temporaryReserve * 1024 ** 2}`,
          `BACKUP_DESTINATION_RESERVE_BYTES=${capacity.filesystem === "temporary" ? 0 : reserve}`,
        ].join("\n"),
      );
      const result = runCapacityCheck(
        fixture,
        capacity,
        fixture.backupDirectory,
        {
          BACKUP_PREFLIGHT_PROFILE: profile,
          INVOCATION_ID: "a".repeat(32),
        },
      );
      expect(result.status).toBe(1);
      expect(
        readWorkRecords(backupRecords(join(fixture.root, "coordination")))
          .backupFailure,
      ).toEqual({ invocationId: "a".repeat(32), reason: "insufficient_space" });
      expect(result.stderr).toContain(
        `Insufficient space for backup on ${capacity.filesystem} filesystem`,
      );
      expect(result.stderr).toMatch(
        new RegExp(`estimated \\d+, reserve ${reserve}\\)`),
      );
      expect(readdirSync(fixture.backupDirectory)).toEqual([]);
      expect(readdirSync(join(fixture.root, "tmp"))).toEqual([]);
    },
  );

  it.each(["", "-1", "1e3", "9007199254740992"])(
    "rejects invalid reserve %j before estimating or staging",
    (value) => {
      const fixture = backupFixture({ generateAgeKeys: false });
      const result = runBackup(fixture, {
        DATABASE_PATH: join(fixture.root, "missing.sqlite3"),
        BACKUP_DESTINATION_RESERVE_BYTES: value,
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        "BACKUP_DESTINATION_RESERVE_BYTES must be a non-negative safe integer",
      );
      expect(readdirSync(fixture.backupDirectory)).toEqual([]);
    },
  );

  it.each([
    { filesystem: "temporary", temporaryMiB: 12, destinationMiB: 32 },
    { filesystem: "destination", temporaryMiB: 32, destinationMiB: 8 },
    { filesystem: "shared", temporaryMiB: 20, destinationMiB: 20 },
  ])("rejects a full $filesystem filesystem before staging", (capacity) => {
    const fixture = backupFixture({ generateAgeKeys: false });
    // The Source is larger than SQLite and contributes to each archive copy.
    updateDatabase(fixture, "UPDATE sources SET size=8*1024*1024");
    const existing = "existing.tar.age";
    const previousBackup = join(fixture.backupDirectory, existing);
    writeFileSync(previousBackup, "existing backup");
    const destination =
      capacity.filesystem === "destination"
        ? join(fixture.backupDirectory, "missing", "backups")
        : fixture.backupDirectory;
    const result = runCapacityCheck(fixture, capacity, destination);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      `Insufficient space for backup on ${capacity.filesystem} filesystem`,
    );
    expect(result.stderr).toMatch(
      /requires at least \d+ free bytes, \d+ available/,
    );
    expect(result.stderr).toContain(
      capacity.filesystem === "temporary"
        ? join(fixture.root, "tmp")
        : destination,
    );
    expect(result.stdout).toBe("");
    expect(readdirSync(fixture.backupDirectory)).toEqual([existing]);
    expect(readFileSync(previousBackup, "utf8")).toBe("existing backup");
    expect(readdirSync(join(fixture.root, "tmp"))).toEqual([]);
    expect(leaseFiles(join(fixture.root, "coordination"))).toEqual([]);
  });

  it("includes committed SQLite pages that have not left the WAL", () => {
    const fixture = backupFixture({ generateAgeKeys: false });
    const database = new DatabaseSync(fixture.databasePath);
    try {
      database.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;");
      const mainBytes = statSync(fixture.databasePath).size;
      const mib = 1024 ** 2;
      database.exec("CREATE TABLE wal_payload (value BLOB)");
      database
        .prepare("INSERT INTO wal_payload VALUES (zeroblob(?))")
        .run(8 * mainBytes);
      expect(statSync(`${fixture.databasePath}-wal`).size).toBeGreaterThan(
        8 * mainBytes,
      );
      expect(statSync(fixture.databasePath).size).toBe(mainBytes);
      // Staging and tar can coexist for the main file alone, but not for the committed snapshot.
      const result = runCapacityCheck(fixture, {
        filesystem: "temporary",
        temporaryMiB: Math.ceil((12 * mainBytes) / mib),
        destinationMiB: Math.ceil((32 * mainBytes) / mib),
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        "Insufficient space for backup on temporary filesystem",
      );
      expect(readdirSync(fixture.backupDirectory)).toEqual([]);
      expect(readdirSync(join(fixture.root, "tmp"))).toEqual([]);
    } finally {
      database.close();
    }
  });

  it("passes preflight when most SQLite pages are on the freelist", () => {
    const fixture = backupFixture({ generateAgeKeys: false });
    const database = new DatabaseSync(fixture.databasePath);
    const availableMiB = 5;
    try {
      database.exec(`
        CREATE TABLE retained_history (value BLOB);
        INSERT INTO retained_history VALUES (zeroblob(16*1024*1024));
        DELETE FROM retained_history;
      `);
      const freelist = Number(
        database.prepare("PRAGMA freelist_count").get()?.freelist_count,
      );
      expect(freelist).toBeGreaterThan(1_000);
      // The live schema must fit, but counting the free pages alone must fail.
      const pageSize = Number(
        database.prepare("PRAGMA page_size").get()?.page_size,
      );
      expect(freelist * pageSize).toBeGreaterThan(availableMiB * 1024 ** 2);
    } finally {
      database.close();
    }
    const result = runCapacityCheck(
      fixture,
      {
        filesystem: "shared",
        temporaryMiB: availableMiB,
        destinationMiB: availableMiB,
      },
      fixture.backupDirectory,
      {
        BACKUP_TEMPORARY_RESERVE_BYTES: "0",
        BACKUP_DESTINATION_RESERVE_BYTES: "0",
      },
    );
    expect(result.stderr).toContain("Backup reached staging");
  });

  it.each([
    {
      reusedMiB: 4,
      error: "Insufficient space for backup on shared filesystem",
    },
    {
      reusedMiB: 8,
      error:
        "Could not create the SQLite snapshot with a 6225920-byte file limit",
    },
  ])(
    "preserves the reserve when a writer reuses $reusedMiB MiB after preflight",
    ({ reusedMiB, error }) => {
      const fixture = backupFixture({ generateAgeKeys: false });
      updateDatabase(
        fixture,
        `
      CREATE TABLE retained_history (value BLOB);
      INSERT INTO retained_history VALUES (zeroblob(16*1024*1024));
      DELETE FROM retained_history;
    `,
      );
      const existing = join(fixture.backupDirectory, "existing.tar.age");
      writeFileSync(existing, "previous backup");
      const result = runCapacityCheck(
        fixture,
        { filesystem: "shared", temporaryMiB: 8, destinationMiB: 8 },
        fixture.backupDirectory,
        {
          BACKUP_TEMPORARY_RESERVE_BYTES: "0",
          BACKUP_DESTINATION_RESERVE_BYTES: String(2 * 1024 ** 2),
        },
        reusedMiB,
      );
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(error);
      const staged = Number(
        readFileSync(join(fixture.root, "snapshot-bytes"), "utf8"),
      );
      expect(staged).toBeGreaterThan(0);
      expect(staged).toBeLessThanOrEqual(6 * 1024 ** 2 - 64 * 1024);
      if (reusedMiB === 4) expect(staged).toBeGreaterThan(4 * 1024 ** 2);
      expect(readdirSync(join(fixture.root, "tmp"))).toEqual([]);
      expect(leaseFiles(join(fixture.root, "coordination"))).not.toContainEqual(
        expect.stringMatching(/^lease-/),
      );
      expect(readdirSync(fixture.backupDirectory)).toEqual([
        "existing.tar.age",
      ]);
      expect(readFileSync(existing, "utf8")).toBe("previous backup");
    },
  );
});

describe.runIf(linuxDescriptorAccess && existsSync("/usr/bin/prlimit"))(
  "growth during the limited SQLite copy",
  () => {
    const mib = 1024 ** 2;
    const limit = (availableMiB: number) => availableMiB * mib - 64 * 1024;
    const invocationId = "b".repeat(32);
    function runGrowth(
      scenario: string,
      filesystem = "shared",
      temporaryMiB = 36,
      destinationMiB = 32,
    ) {
      const fixture = backupFixture({ generateAgeKeys: false });
      updateDatabase(
        fixture,
        `
        CREATE TABLE retained_history (value BLOB);
        INSERT INTO retained_history VALUES (zeroblob(16*1024*1024));
        DELETE FROM retained_history;
      `,
      );
      const existing = join(fixture.backupDirectory, "existing.tar.age");
      writeFileSync(existing, "previous backup");
      const result = runCapacityCheck(
        fixture,
        {
          filesystem,
          temporaryMiB: 8,
          destinationMiB: 8,
          retry: { temporaryMiB, destinationMiB },
        },
        fixture.backupDirectory,
        {
          GROWTH_SCENARIO: scenario,
          INVOCATION_ID: invocationId,
          PATH: readableBackupPath(fixture.root),
          BACKUP_TEMPORARY_RESERVE_BYTES: String(mib),
          BACKUP_DESTINATION_RESERVE_BYTES: String(2 * mib),
        },
        scenario === "unchanged" ? 0 : 8,
      );
      const coordination = join(fixture.root, "coordination");
      const records = readWorkRecords(backupRecords(coordination));
      expect(records.backup?.state).toBe("finished");
      expect(leaseFiles(coordination)).toEqual(["snapshot.lock"]);
      expect(readdirSync(join(fixture.root, "tmp"))).toEqual([]);
      expect(readFileSync(existing, "utf8")).toBe("previous backup");
      const archives = readdirSync(fixture.backupDirectory).filter(
        (name) => name !== basename(existing),
      );
      const log = join(fixture.root, "attempts");
      const attempts = existsSync(log)
        ? readFileSync(log, "utf8").trim().split("\n").map(Number)
        : [];
      if (scenario !== "success") {
        expect(result.status, result.stderr).toBe(1);
        expect(result.stdout).toBe("");
        expect(archives).toEqual([]);
      }
      return {
        fixture,
        result,
        attempts,
        archives,
        failure: records.backupFailure,
      };
    }

    it.each([
      ["shared", 36, 32, 6, 30],
      ["separate", 24, 12, 7, 23],
    ] as const)(
      "publishes only the complete second copy on %s storage",
      (filesystem, temporary, destination, first, second) => {
        const { fixture, result, attempts, archives, failure } = runGrowth(
          "success",
          filesystem,
          temporary,
          destination,
        );
        expect(result.status, result.stderr).toBe(0);
        expect(attempts).toEqual([limit(first), limit(second)]);
        expect(failure).toBeUndefined();
        expect(archives).toEqual([
          expect.stringMatching(/^latex-renderer-.*\.tar\.age$/),
        ]);
        const work = join(fixture.root, "extracted");
        mkdirSync(work);
        runCommand("tar", [
          "-C",
          work,
          "-xf",
          join(fixture.backupDirectory, archives[0] ?? "missing.age"),
        ]);
        const copy = new DatabaseSync(join(work, "renderer.sqlite3"), {
          readOnly: true,
        });
        try {
          expect(
            copy.prepare("PRAGMA integrity_check").get()?.integrity_check,
          ).toBe("ok");
          expect(
            copy
              .prepare("SELECT length(value) AS bytes FROM retained_history")
              .get()?.bytes,
          ).toBe(8 * mib);
        } finally {
          copy.close();
        }
      },
    );

    it.each([
      ["twice", "data_growth", "SIGXFSZ"],
      ["other", "other", "SQLITE_FULL"],
    ])("stops after two attempts for %s", (scenario, reason, error) => {
      const { attempts, result, failure } = runGrowth(scenario);
      expect(result.stderr).toContain(error);
      expect(attempts).toEqual([limit(6), limit(30)]);
      expect(failure).toEqual({ invocationId, reason });
    });

    it("carries repeated growth from the limited writer through monitoring and keeps its history after recovery", async () => {
      const { fixture, result, attempts, failure } = runGrowth("twice");
      expect(result.stderr).toContain("SIGXFSZ");
      expect(attempts).toEqual([limit(6), limit(30)]);
      expect(failure).toStrictEqual({ invocationId, reason: "data_growth" });
      const directory = join(fixture.root, "coordination");
      // The notification setup module also imports backup-control indirectly.
      // Install the host stub before loading either of them.
      const systemctl = vi.fn<(file: string, args: string[]) => string>();
      vi.doMock("node:child_process", async (original) => ({
        ...(await original<typeof import("node:child_process")>()),
        execFileSync: systemctl,
      }));
      const {
        backupMarkers,
        operations,
        readBackupStatus,
        retainedBackup,
        systemctlStatus,
        unit,
      } = await import("./fixtures/backup-failure.js").finally(() =>
        vi.doUnmock("node:child_process"),
      );
      const marker = backupMarkers(directory);
      const retry = "c".repeat(32);
      let service = unit("failed", "exit-code", invocationId);
      systemctl.mockImplementation((_file, args) =>
        systemctlStatus(args, service),
      );
      const status = () => readBackupStatus(directory);
      const { start, iso, db, restart, store, owner, sent } =
        retainedBackup(status);
      await marker(invocationId, "start", start);
      await marker(invocationId, "exit-code", start + 20);
      const target = "backup_create_" + invocationId;
      const details = {
        backupFailure: "data_growth",
        nextBackupAt: "2030-01-01T02:27:43.000Z",
      };
      expect(await status()).toMatchObject({
        ...details,
        backup: { invocationId, active: "failed", result: "exit-code" },
        auditOperations: [
          {
            id: target,
            type: "create",
            startedAt: iso(start),
            finishedAt: iso(start + 20),
            status: "failed",
          },
        ],
      });
      const history = () => db.auditLogs.search(operations, [], true);
      const poll = restart();
      await poll();
      const incident = store.open("backup_failed");
      if (!incident) throw new Error("Missing growth notification");
      expect(incident).toMatchObject(details);
      const failed = history().items[0];
      expect(failed).toMatchObject({
        actor_type: "system",
        target_id: target,
        created_at: iso(start),
        outcome: "failed",
        completion: {
          result: "failed",
          created_at: iso(start + 20),
          backupFailure: "data_growth",
        },
      });
      await poll();
      expect(history().items).toStrictEqual([failed]);
      const resumed = restart();
      await marker(retry, "start", start + 60);
      service = unit("activating", "success", retry);
      expect(await status()).toMatchObject(details);
      await resumed();
      await resumed();
      expect(store.open("backup_failed")).toStrictEqual(incident);
      const running = history();
      expect(running.total).toBe(2);
      expect(
        running.items.find((row) => row.target_id === target),
      ).toStrictEqual(failed);
      expect(
        running.items.find((row) => row.target_id === "backup_create_" + retry),
      ).not.toHaveProperty("completion");
      const base = {
        id: incident.id,
        kind: "backup_failed",
        severity: "critical",
      };
      const opened = {
        ...base,
        state: "opened",
        time: incident.openedAt,
        ...details,
      };
      expect(sent).toStrictEqual({ webhook: [opened], smtp: [opened] });
      await marker(retry, "success", start + 90);
      service = unit("inactive", "success");
      expect(await status()).not.toHaveProperty("backupFailure");
      await resumed();
      await resumed();
      expect(store.open("backup_failed")).toBeUndefined();
      const closed = store.get(owner, incident.id);
      expect(closed.closedAt).toBeTruthy();
      const events = [
        opened,
        { ...base, state: "resolved", time: closed.closedAt },
      ];
      expect(sent).toStrictEqual({ webhook: events, smtp: events });
      const after = history();
      expect(after.total).toBe(2);
      expect(after.items.find((row) => row.target_id === target)).toStrictEqual(
        failed,
      );
      const success = after.items.find(
        (row) => row.target_id === "backup_create_" + retry,
      );
      expect(success?.completion).toMatchObject({
        result: "succeeded",
        created_at: iso(start + 90),
      });
      expect(success?.completion).not.toHaveProperty("backupFailure");
      expect(JSON.stringify(db.auditLogs.search(operations))).not.toMatch(
        /backupFailure|data_growth/,
      );
    });

    it("stops before the writer if free space no longer covers the original DB", () => {
      const { attempts, result, failure } = runGrowth("lost");
      expect(result.stderr).toContain(
        "Insufficient space for backup on shared filesystem",
      );
      expect(attempts).toEqual([]);
      expect(failure).toEqual({ invocationId, reason: "insufficient_space" });
    });

    it.each([
      ["shared", "insufficient", 36, 24],
      ["temporary", "insufficient", 16, 32],
      ["destination", "insufficient", 32, 10],
      ["destination", "files", 32, 13],
    ] as const)(
      "rechecks the %s reserve before retrying (%s)",
      (filesystem, scenario, temporary, destination) => {
        const { attempts, result, failure } = runGrowth(
          scenario,
          filesystem,
          temporary,
          destination,
        );
        expect(result.stderr).toContain(
          `Insufficient space for backup on ${filesystem} filesystem`,
        );
        expect(attempts).toEqual([limit(filesystem === "shared" ? 6 : 7)]);
        expect(failure).toEqual({ invocationId, reason: "insufficient_space" });
      },
    );

    it.each([
      ["stderr", "SQLITE_FULL"],
      ["ioerr", "Unrelated I/O error"],
      ["unchanged", "SIGXFSZ"],
      ["short", "SIGXFSZ"],
      ["cleanup", "Cannot discard snapshot"],
    ])("does not start another writer for %s", (scenario, error) => {
      const { attempts, result, failure } = runGrowth(scenario);
      expect(result.stderr).toContain(error);
      expect(attempts).toEqual([limit(6)]);
      expect(failure).toEqual({ invocationId, reason: "other" });
    });
  },
);

it.runIf(linuxDescriptorAccess)(
  "records the creating release in the backup manifest",
  () => {
    const fixture = backupFixture({ generateAgeKeys: false });
    const environment = { PATH: readableBackupPath(fixture.root) };
    const application = {
      version: "1.7.2-rc.6",
      commit: "a".repeat(40),
      rendererRuntimeFingerprint: "b".repeat(64),
    };
    writeFileSync(
      join(fixture.root, ".latex-renderer-release.json"),
      JSON.stringify(application),
    );
    const created = runBackup(fixture, environment, fixture.root);
    expect(created.status, created.stderr).toBe(0);
    const archive = backupArchive(fixture);
    const manifest = spawnSync("tar", ["-xOf", archive, "manifest.json"], {
      encoding: "utf8",
    });
    expect(manifest.status, manifest.stderr).toBe(0);
    expect(JSON.parse(manifest.stdout)).toMatchObject({ application });
  },
);

describe.runIf(ageAvailable && linuxDescriptorAccess)(
  "Project Source backup boundary",
  () => {
    it("backs up and verifies a schema 042 recovery point before upgrade", () => {
      const fixture = backupFixture({ schemaVersion: 42 });
      const created = runBackup(fixture);
      expect(created.status, created.stderr).toBe(0);
      const restored = runRestore(fixture, backupArchive(fixture));
      expect(restored.status, restored.stderr).toBe(0);
      const report = JSON.parse(restored.stdout) as {
        migrations: { version: number }[];
      };
      expect(report).toMatchObject({
        event: "restore_test.completed",
        projectSourceCount: 1,
        projectFinalArtifactCount: 0,
      });
      expect(report.migrations.at(-1)?.version).toBe(42);
    });

    it("verifies a v1.12.0 recovery point with its source and output-only font", () => {
      const fixture = backupFixture({ schemaVersion: 63 });
      const row = registration("1", backupActor.userId);
      const db = new RendererDatabase(fixture.databasePath);
      try {
        db.fonts.reserve(row);
        db.fonts.finish(row.id, "ready");
      } finally {
        db.close();
      }
      mkdirSync(join(fixture.storageRoot, "fonts"));
      writeFileSync(join(fixture.storageRoot, "fonts", row.sha256), "output");
      const created = runBackup(fixture);
      expect(created.status, created.stderr).toBe(0);
      const restored = runRestore(fixture, backupArchive(fixture));
      expect(restored.status, restored.stderr).toBe(0);
      const report = JSON.parse(restored.stdout) as {
        migrations: { version: number }[];
      };
      expect(report).toMatchObject({ projectSourceCount: 1 });
      expect(report.migrations.at(-1)?.version).toBe(63);
      const work = decryptBackup(fixture);
      expect(readdirSync(join(work, "fonts"))).toEqual([row.sha256]);
      rmSync(join(work, "fonts", row.sha256));
      expect(runRestore(fixture, encryptBackup(fixture, work)).status).not.toBe(
        0,
      );
    });

    it("rejects a development font database even with a matching archive digest", () => {
      const fixture = backupFixture();
      const backup = runBackup(fixture);
      expect(backup.status, backup.stderr).toBe(0);
      const live = readFileSync(fixture.databasePath);
      const work = decryptBackup(fixture);
      const databasePath = join(work, "renderer.sqlite3");
      updateDatabase(
        { ...fixture, databasePath },
        "ALTER TABLE font_registration_evidence DROP COLUMN record_sha256",
      );
      const bytes = readFileSync(databasePath);
      const manifest = readManifest(work);
      manifest.database = {
        size: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      };
      writeFileSync(join(work, "manifest.json"), JSON.stringify(manifest));
      const restored = runRestore(fixture, encryptBackup(fixture, work));
      expect(restored.status).not.toBe(0);
      expect(restored.stderr).toContain("development build");
      expect(restored.stderr).toContain(
        "same verified v1.12.x backup (schema 063)",
      );
      expect(readFileSync(fixture.databasePath).equals(live)).toBe(true);
    });

    it("round-trips a staged source registration and rejects damaged evidence", async () => {
      const fixture = backupFixture();
      const db = new RendererDatabase(fixture.databasePath);
      const { storageRoot } = fixture;
      let proof: string;
      try {
        const op = fontGeneration(db, storageRoot, backupActor.userId).start();
        await op.stage();
        proof = op.evidence.sha256;
      } finally {
        db.close();
      }
      const created = runBackup(fixture);
      expect(created.status, created.stderr).toBe(0);
      const restored = runRestore(fixture, backupArchive(fixture));
      expect(restored.status, restored.stderr).toBe(0);
      const work = decryptBackup(fixture);
      const hashes = readdirSync(join(storageRoot, "fonts")).sort();
      expect(readdirSync(join(work, "fonts")).sort()).toEqual(hashes);
      for (const hash of hashes)
        expect(readFileSync(join(work, "fonts", hash))).toEqual(
          readFileSync(join(storageRoot, "fonts", hash)),
        );
      writeFileSync(join(work, "fonts", proof), "damaged");
      expect(runRestore(fixture, encryptBackup(fixture, work)).status).not.toBe(
        0,
      );
      rmSync(join(storageRoot, "fonts", proof));
      expect(runBackup(fixture).status).not.toBe(0);
    });

    it("leases and restores a disabled registration with its evidence and both saved selections", async () => {
      const fixture = backupFixture();
      const { databasePath, storageRoot, revisionId } = fixture;
      const { row, record, contents } = unpackedRegistration(
        backupActor.userId,
      );
      const coordination = join(fixture.root, "coordination");
      mkdirSync(coordination);
      mkdirSync(join(storageRoot, "fonts"));
      for (const text of contents)
        writeFileSync(join(storageRoot, "fonts", blob(text).sha256), text);
      const db = new RendererDatabase(databasePath);
      let jobId: string;
      try {
        db.fonts.reserve(row, record);
        db.fonts.finish(row.id, "ready");
        jobId = addBackupJob(fixture, db, []);
        db.raw
          .prepare("UPDATE font_versions SET state='disabled' WHERE id=?")
          .run(row.id);
        db.raw
          .prepare("UPDATE project_revisions SET font_selection=? WHERE id=?")
          .run(row.id, revisionId);
        db.raw
          .prepare("INSERT INTO revision_fonts VALUES (?,?)")
          .run(revisionId, row.id);
        db.raw.prepare("INSERT INTO job_fonts VALUES (?,?)").run(jobId, row.id);
      } finally {
        db.close();
      }
      const paused = startPausedBackup(fixture, coordination);
      try {
        await paused.waitUntilCopying();
        const lease = readdirSync(coordination).find((name) =>
          name.startsWith("lease-"),
        );
        expect(
          JSON.parse(
            readFileSync(join(coordination, lease ?? "missing"), "utf8"),
          ),
        ).toEqual(
          expect.arrayContaining(
            contents.map((text) => "font_" + blob(text).sha256),
          ),
        );
        await paused.finish();
      } finally {
        await paused.stop();
      }
      const restored = runRestore(fixture, backupArchive(fixture));
      expect(restored.status, restored.stderr).toBe(0);
      const work = decryptBackup(fixture);
      expect(readdirSync(join(work, "fonts")).sort()).toEqual(
        contents.map((text) => blob(text).sha256).sort(),
      );
      for (const text of contents)
        expect(
          readFileSync(join(work, "fonts", blob(text).sha256), "utf8"),
        ).toBe(text);
      const copy = new RendererDatabase(join(work, "renderer.sqlite3"));
      try {
        expect(copy.fonts.rights(row.userId, row.id).record).toEqual(record);
        expect(copy.fonts.forJob(jobId)).toMatchObject([
          { sha256: row.sha256 },
        ]);
        expect(copy.raw.prepare("SELECT * FROM revision_fonts").all()).toEqual([
          { revision_id: revisionId, font_id: row.id },
        ]);
      } finally {
        copy.close();
      }
      writeFileSync(join(work, "fonts", blob("Terms").sha256), "terms");
      const corrupt = runRestore(fixture, encryptBackup(fixture, work));
      expect(corrupt.status).not.toBe(0);
      expect(corrupt.stderr).toContain("Font backup file is invalid");
      rmSync(join(storageRoot, "fonts", record.license.evidence.sha256));
      const missing = runBackup(fixture);
      expect(missing.status).not.toBe(0);
      expect(missing.stderr).toMatch(/ENOENT|missing/);
      expect(
        readdirSync(fixture.backupDirectory).filter((name) =>
          name.endsWith(".age"),
        ),
      ).toHaveLength(1);
    });

    it("collects a Source lease after its backup process is killed", async () => {
      const root = mkdtempSync(join(tmpdir(), "backup-crash-lease-"));
      roots.push(root);
      const id = `source_${"2".repeat(32)}`;
      const module = new URL(
        "../deploy/scripts/backup-source-protection.mjs",
        import.meta.url,
      ).href;
      const script = `
        const { protectBackupSources } = await import(process.argv[1]);
        await protectBackupSources(process.argv[2], () => [{id: process.argv[3]}]);
        process.stdout.write("ready\\n");
        setInterval(() => {}, 30000);
      `;
      const child = spawn(
        process.execPath,
        ["--input-type=module", "-e", script, module, root, id],
        { stdio: ["ignore", "pipe", "pipe"] },
      );
      const stopped = once(child, "close");
      try {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(
            () => reject(new Error("Backup lease fixture did not start")),
            5000,
          );
          child.stdout.once("data", (chunk: Buffer) => {
            clearTimeout(timer);
            if (chunk.toString().trim() === "ready") resolve();
            else reject(new Error("Unexpected backup lease fixture output"));
          });
          void stopped.then(() => {
            clearTimeout(timer);
            reject(new Error("Backup lease fixture exited before startup"));
          }, reject);
        });
        expect(
          await claimUnprotectedSources(root, (protectedIds) => protectedIds),
        ).toEqual([id]);
        child.kill("SIGKILL");
        await stopped;
        await vi.waitFor(async () => {
          expect(
            await claimUnprotectedSources(root, (protectedIds) => protectedIds),
          ).toEqual([]);
          expect(readdirSync(root)).toEqual(["snapshot.lock"]);
        });
      } finally {
        if (child.exitCode === null && child.signalCode === null)
          child.kill("SIGKILL");
        await stopped;
      }
    });

    it("keeps only snapshot Sources through live Project deletion and cleanup", async () => {
      const fixture = backupFixture();
      const coordination = join(fixture.root, "coordination");
      mkdirSync(coordination);
      const other = `source_${"2".repeat(32)}`;
      const otherPath = join(
        fixture.storageRoot,
        "sources",
        other,
        "source.zip",
      );
      mkdirSync(join(otherPath, ".."), { recursive: true });
      writeFileSync(otherPath, "unreferenced input");
      updateDatabase(
        fixture,
        `
        INSERT INTO sources
          (id,owner_user_id,size,sha256,storage_key,status,created_at,updated_at,expires_at)
        SELECT '${other}',owner_user_id,18,sha256,'sources/${other}/source.zip',
          'ready',created_at,updated_at,'2025-01-01' FROM sources WHERE id='${fixture.sourceId}'
      `,
      );
      const snapshot = join(fixture.root, "point-in-time.sqlite3");
      const lease = await protectBackupSources(coordination, () => {
        const live = new DatabaseSync(fixture.databasePath, { readOnly: true });
        try {
          live.prepare("VACUUM INTO ?").run(snapshot);
        } finally {
          live.close();
        }
        const copy = new DatabaseSync(snapshot, { readOnly: true });
        try {
          const source = copy
            .prepare("SELECT source_id AS id FROM project_revisions")
            .get();
          return [{ id: String(source?.id) }];
        } finally {
          copy.close();
        }
      });
      const secondLease = await protectBackupSources(
        coordination,
        () => lease.sources,
      );
      try {
        updateDatabase(
          fixture,
          `
          UPDATE projects SET deleted_at='2025-01-01';
          UPDATE sources SET expires_at='2025-01-01';
        `,
        );
        runCleanup(fixture, coordination);
        expect(existsSync(fixture.sourcePath)).toBe(true);
        expect(existsSync(otherPath)).toBe(false);
        await lease.release();
        runCleanup(fixture, coordination);
        expect(existsSync(fixture.sourcePath)).toBe(true);
      } finally {
        await lease.release();
        await secondLease.release();
      }
      // The next cleanup also collects a lease left behind by a killed process.
      const stale = "lease-00000000-0000-0000-0000-000000000000";
      writeFileSync(
        join(coordination, stale),
        JSON.stringify(lease.sources.map(({ id }) => id)),
      );
      runCleanup(fixture, coordination);
      expect(existsSync(fixture.sourcePath)).toBe(false);
      expect(leaseFiles(coordination)).toEqual(["snapshot.lock"]);
    }, 30_000);

    // No Job independently prevents cleanup of this revision's Source.
    function addUnrenderedRevision(fixture: ReturnType<typeof backupFixture>) {
      const sourceId = `source_${"4".repeat(32)}`;
      const key = `sources/${sourceId}/source.zip`;
      const path = join(fixture.storageRoot, key);
      const revisionId = `revision_${"4".repeat(32)}`;
      const bytes = Buffer.from("unrendered revision archive\n");
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, bytes);
      const db = new RendererDatabase(fixture.databasePath);
      try {
        db.raw
          .prepare(
            `INSERT INTO sources
              (id,owner_user_id,size,sha256,storage_key,status,created_at,updated_at,expires_at)
             SELECT ?,owner_user_id,?,?,?,status,created_at,updated_at,expires_at
             FROM sources WHERE id=?`,
          )
          .run(
            sourceId,
            bytes.length,
            createHash("sha256").update(bytes).digest("hex"),
            key,
            fixture.sourceId,
          );
        db.projects.insertRevision({
          id: revisionId,
          projectId: fixture.projectId,
          sourceId,
          displayName: "Unrendered revision",
          originalFilename: "main.tex",
          entrypoint: "main.tex",
          timestamp: new Date().toISOString(),
        });
      } finally {
        db.close();
      }
      return { sourceId, path, revisionId, bytes };
    }

    it("collects only the Sources released by a stopped backup while another backup copies", async () => {
      const fixture = backupFixture();
      const coordination = join(fixture.root, "coordination");
      mkdirSync(coordination);
      const { path: firstOnlyPath, revisionId: firstOnlyRevision } =
        addUnrenderedRevision(fixture);
      const first = startPausedBackup(fixture, coordination);
      let second: ReturnType<typeof startPausedBackup> | undefined;
      try {
        await first.waitUntilCopying();
        updateDatabase(
          fixture,
          `DELETE FROM project_revisions WHERE id='${firstOnlyRevision}'`,
        );
        second = startPausedBackup(fixture, coordination);
        await second.waitUntilCopying();
        expect(leaseFiles(coordination)).toHaveLength(3);
        updateDatabase(
          fixture,
          `UPDATE projects SET deleted_at='2025-01-01';
           UPDATE sources SET expires_at='2025-01-01';`,
        );
        runCleanup(fixture, coordination);
        expect(existsSync(firstOnlyPath)).toBe(true);
        expect(existsSync(fixture.sourcePath)).toBe(true);

        expect(await first.stop()).toEqual([null, "SIGKILL"]);
        await vi.waitFor(
          () => {
            runCleanup(fixture, coordination);
            expect(existsSync(firstOnlyPath)).toBe(false);
            expect(leaseFiles(coordination)).toHaveLength(2);
          },
          { timeout: 5_000 },
        );
        expect(existsSync(fixture.sourcePath)).toBe(true);

        await second.finish();
        runCleanup(fixture, coordination);
        expect(existsSync(fixture.sourcePath)).toBe(false);
        expect(leaseFiles(coordination)).toEqual(["snapshot.lock"]);
        expect(readdirSync(fixture.backupDirectory)).toHaveLength(1);
        const restored = runRestore(fixture, backupArchive(fixture));
        expect(restored.status, restored.stderr).toBe(0);
        expect(JSON.parse(restored.stdout)).toMatchObject({
          projectSourceCount: 1,
          projectRevisionCount: 1,
        });
      } finally {
        await Promise.all([first.stop(), second?.stop()]);
      }
    });

    it("creates and verifies a backup with managed snapshot protection enabled", () => {
      const fixture = backupFixture();
      const coordination = join(fixture.root, "coordination");
      mkdirSync(coordination);
      const created = runBackup(fixture, {
        BACKUP_SOURCE_COORDINATION_DIR: coordination,
      });
      expect(created.status, created.stderr).toBe(0);
      expect(leaseFiles(coordination)).toEqual(["snapshot.lock"]);
      const restored = runRestore(fixture, backupArchive(fixture));
      expect(restored.status, restored.stderr).toBe(0);
      expect(JSON.parse(restored.stdout)).toMatchObject({
        projectSourceCount: 1,
      });
    }, 20_000);

    describe("under host load", () => {
      const loadedBackup = (scheduled: boolean) => {
        const fixture = backupFixture();
        const coordination = join(fixture.root, "coordination");
        const readings = join(fixture.root, "readings");
        mkdirSync(coordination);
        mkdirSync(readings);
        writeFileSync(
          join(readings, "io"),
          "some avg10=95.00\nfull avg10=90.00 avg60=90.00\n",
        );
        if (scheduled) writeFileSync(join(readings, "timer-stamp"), "");
        const environment = {
          BACKUP_SOURCE_COORDINATION_DIR: coordination,
          INVOCATION_ID: "b".repeat(32),
          IMAGE_MANAGER_STATE_ROOT: join(fixture.root, "images"),
          HOST_READINGS_DIRECTORY: readings,
          NODE_OPTIONS: `--import=${new URL("./fixtures/host-readings.mjs", import.meta.url).href}`,
        };
        const record = () =>
          readWorkRecords(backupRecords(coordination)).backup;
        const wait = async () => {
          const child = spawn(process.execPath, ["deploy/scripts/backup.mjs"], {
            env: backupEnvironment(fixture, environment),
            stdio: ["ignore", "pipe", "inherit"],
            timeout: 20_000,
            killSignal: "SIGKILL",
          });
          const closed = once(child, "close");
          let output = "";
          child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
            output += chunk;
          });
          await vi.waitFor(
            () => {
              expect(record()).toMatchObject({
                state: "waiting",
                reasons: ["io_pressure"],
              });
            },
            { timeout: 10_000 },
          );
          // It waits before it takes the snapshot lock or creates a file.
          expect(readdirSync(coordination)).toEqual(["management-backup.json"]);
          expect(readdirSync(fixture.backupDirectory)).toEqual([]);
          return { child, closed, output: () => output };
        };
        return { fixture, environment, record, wait };
      };

      it("holds a scheduled backup until an administrator requests one", async () => {
        const { fixture, record, wait } = loadedBackup(true);
        const path = backupRecords(join(fixture.root, "coordination"));
        const previous = {
          invocationId: "a".repeat(32),
          reason: "key",
        } as const;
        saveWorkRecord(path, "backupFailure", previous);
        const { child, closed, output } = await wait();
        expect(readWorkRecords(path).backupFailure).toEqual(previous);
        child.kill("SIGCONT");
        expect((await closed)[0]).toBe(0);
        expect(output()).toContain(
          '"event":"backup.wait_ended","outcome":"requested"',
        );
        expect(record()?.state).toBe("finished");
        expect(readWorkRecords(path)).not.toHaveProperty("backupFailure");
        expect(readdirSync(fixture.backupDirectory)).toHaveLength(1);
      }, 30_000);

      it("starts at once when an update restarts a waiting backup", async () => {
        const { fixture, environment, wait } = loadedBackup(true);
        const { child, closed } = await wait();
        child.kill("SIGTERM");
        await closed;
        const restarted = runBackup(fixture, environment);
        expect(restarted.status, restarted.stderr).toBe(0);
        expect(restarted.stdout).not.toContain("backup.waiting");
        expect(readdirSync(fixture.backupDirectory)).toHaveLength(1);
      }, 30_000);

      it("starts a manual backup at once after a trigger joined a running one", async () => {
        const { fixture, environment, record } = loadedBackup(false);
        const readings = environment.HOST_READINGS_DIRECTORY;
        const child = spawn(process.execPath, ["deploy/scripts/backup.mjs"], {
          env: backupEnvironment(fixture, environment),
          stdio: "ignore",
          timeout: 20_000,
          killSignal: "SIGKILL",
        });
        const closed = once(child, "close");
        await vi.waitFor(
          () => {
            expect(record()?.state).toBe("running");
          },
          { timeout: 10_000, interval: 5 },
        );
        writeFileSync(join(readings, "timer-stamp"), "");
        expect((await closed)[0]).toBe(0);
        expect(record()?.state).toBe("finished");
        const manual = runBackup(fixture, environment);
        expect(manual.status, manual.stderr).toBe(0);
        expect(manual.stdout).not.toContain("backup.waiting");
      }, 30_000);

      it("starts a manual backup at once", () => {
        const { fixture, environment } = loadedBackup(false);
        const created = runBackup(fixture, environment);
        expect(created.status, created.stderr).toBe(0);
        expect(created.stdout).not.toContain("backup.waiting");
      }, 20_000);
    });

    it("protects individual outputs during backup and download after release, then restores their bytes", async () => {
      const fixture = backupFixture();
      const { projectId, revisionId, storageRoot } = fixture;
      const coordination = join(fixture.root, "coordination");
      mkdirSync(coordination);
      const db = new RendererDatabase(fixture.databasePath);
      try {
        const retention = new ProjectOutputRetention(db);
        db.settings.setUserLimit(
          backupActor.userId,
          "max_user_storage_bytes",
          2 * 1024 ** 3,
          true,
        );
        db.settings.setUserLimit(
          backupActor.userId,
          "max_user_active_jobs",
          3,
          false,
        );
        const draftId = addBackupJob(
          fixture,
          db,
          [],
          undefined,
          "job_" + "c".repeat(32),
        );
        db.raw
          .prepare(
            "INSERT INTO job_draft_inputs(job_id,project_id,draft_version) VALUES (?,?,1)",
          )
          .run(draftId, projectId);
        db.raw
          .prepare("INSERT INTO draft_work_cache VALUES (?,1,?,?,?,128)")
          .run(draftId, projectId, backupActor.userId, "a".repeat(64));
        const jobId = addBackupJob(fixture, db, [
          ["pdf", "result.pdf", "retained"],
        ]);
        const target = { jobId, revisionId };
        const apply = async (change: "individual" | "pin" | "release") => {
          const input = {
            change,
            ...(change === "individual" ? {} : { target }),
          };
          const { plan } = await retention.update(
            backupActor,
            projectId,
            input,
            storageRoot,
          );
          if (!plan) throw new Error("Expected a review");
          return retention.update(
            backupActor,
            projectId,
            { ...input, planHash: plan.planHash },
            storageRoot,
          );
        };
        await apply("individual");
        await apply("pin");
        db.raw
          .prepare("UPDATE jobs SET completed_at=?,output_size=8 WHERE id=?")
          .run(new Date(Date.now() - 31 * 86400000).toISOString(), jobId);
        const pdf = db.artifacts.getDownloadable(jobId, "result.pdf");
        if (!pdf) throw new Error("Expected a retained PDF");
        const paused = startPausedBackup(fixture, coordination);
        try {
          await paused.waitUntilCopying();
          db.artifacts.createLease({
            id: "download",
            jobId,
            artifactId: pdf.id,
            createdAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + 3600000).toISOString(),
          });
          await apply("release");
          expect(
            db.artifacts.getDownloadable(jobId, "result.pdf"),
          ).toBeUndefined();
          runCleanup(fixture, coordination);
          expect(db.jobs.get(jobId)?.status).toBe("succeeded");
          await paused.finish();
        } finally {
          await paused.stop();
        }
        runCleanup(fixture, coordination);
        expect(db.jobs.get(jobId)?.status).toBe("succeeded");
        db.raw.exec("DELETE FROM artifact_download_leases WHERE id='download'");
        runCleanup(fixture, coordination);
        expect(db.jobs.get(jobId)?.status).toBe("deleted");
        const restored = runRestore(fixture, backupArchive(fixture));
        expect(restored.status, restored.stderr).toBe(0);
        const work = decryptBackup(fixture);
        const copy = new RendererDatabase(join(work, "renderer.sqlite3"));
        try {
          expect(
            new ProjectOutputRetention(copy).get(backupActor, projectId),
          ).toMatchObject({
            mode: "individual",
            keptJobs: [{ ...target, bytes: 8, reason: "individual" }],
          });
          expect(
            copy.settings.activeJobLimit(backupActor.userId),
          ).toMatchObject({ value: 3, source: "user" });
          expect(
            copy.settings.userLimit(
              backupActor.userId,
              "max_user_storage_bytes",
              1024 ** 3,
            ),
          ).toMatchObject({ value: 2 * 1024 ** 3, source: "user" });
          expect(
            copy.raw.prepare("SELECT * FROM draft_work_cache").get(),
          ).toBeUndefined();
          expect(
            copy.raw
              .prepare(
                "SELECT draft_version FROM job_draft_inputs WHERE job_id=?",
              )
              .get(draftId),
          ).toEqual({ draft_version: 1 });
          expect(copy.jobs.get(jobId)?.output_size).toBe(8);
          expect(
            readFileSync(
              join(work, "jobs", jobId, "outputs/1/result.pdf"),
              "utf8",
            ),
          ).toBe("retained");
        } finally {
          copy.close();
        }
      } finally {
        db.close();
      }
    }, 30000);

    it("protects revision inputs, exact final outputs and registered fonts through cleanup after a child holding the lease dies", async () => {
      const fixture = backupFixture();
      const { projectId, revisionId, sourceId, storageRoot } = fixture;
      const extra = addUnrenderedRevision(fixture);
      const input = readFileSync(fixture.sourcePath);
      const actor = {
        userId: "user_backup_owner",
        type: "user",
        id: "user_backup_owner",
      };
      const jobId = `job_${"b".repeat(32)}`;
      const timestamp = new Date().toISOString();
      const storage = `jobs/${jobId}/outputs`;
      const outputs = [
        ["pdf", 1, "result.pdf"],
        ["svg_manifest", 2, "svg/manifest.json"],
        ["svg", 2, "svg/objects/math-000001.svg"],
      ] as const;
      const auxiliary = [
        ["log", 1, "compile.log"],
        ["preview", 1, "previews/page-1.png"],
      ] as const;
      const coordination = join(fixture.root, "coordination");
      mkdirSync(coordination);
      const database = new RendererDatabase(fixture.databasePath);
      const projects = new ProjectOperations(database);
      try {
        const fonts = new RendererFontStore(database, storageRoot, 2 ** 24, 0);
        const bytes = readFileSync(fontFile);
        const font = await fonts.upload(actor.userId, fontDeclaration, bytes);
        const fontPath = join("fonts", font.sha256);
        const principal = database.webPrincipals.ensure(actor.userId);
        database.jobs.insertQueued({
          id: jobId,
          userId: actor.userId,
          sourceId,
          timestamp,
          entrypoint: "main.tex",
          projectRevisionId: revisionId,
          rendererVersion: "test",
          reservedOutputBytes: 0,
          outputs: ["pdf", "svg"],
          serviceAccountId: principal.service_account_id,
          apiKeyId: principal.api_key_id,
        });
        database.transitionJob(jobId, ["queued"], "succeeded", {
          completed_at: timestamp,
        });
        for (const [type, generation, relativePath] of [
          ...outputs,
          ...auxiliary,
        ]) {
          const path = join(
            storageRoot,
            storage,
            String(generation),
            relativePath,
          );
          mkdirSync(dirname(path), { recursive: true });
          const content = type === "svg_manifest" ? svgManifest : relativePath;
          writeFileSync(path, content);
          database.artifacts.insert({
            id: `artifact_${type}`,
            job_id: jobId,
            type,
            storage_generation: generation,
            relative_path: relativePath,
            sha256: createHash("sha256").update(content).digest("hex"),
            size: content.length,
            created_at: timestamp,
          });
        }
        const selected = await projects.updateFinalVersion(
          actor,
          projectId,
          { expectedSelectionRevision: null, target: { revisionId, jobId } },
          storageRoot,
        );
        database.raw
          .prepare("UPDATE jobs SET completed_at=? WHERE id=?")
          .run(new Date(Date.now() - 31 * 86_400_000).toISOString(), jobId);

        expect(runCleanup(fixture, coordination)).toMatchObject({
          cleanupBacklog: { count: 0 },
        });
        for (const [, generation, relativePath] of auxiliary)
          expect(
            existsSync(
              join(storageRoot, storage, String(generation), relativePath),
            ),
          ).toBe(false);
        const paused = startPausedBackup(fixture, coordination, true);
        const active = () =>
          withBackupLeaseState(coordination, (state) => state.hasActiveLease);
        try {
          await paused.waitUntilCopying();
          expect(await active()).toBe(true);
          await projects.updateFinalVersion(
            actor,
            projectId,
            {
              expectedSelectionRevision: selected.selectionRevision,
              target: null,
            },
            storageRoot,
          );
          fonts.change(actor.userId, font.id, "delete");
          database.raw.exec(`
            UPDATE projects SET deleted_at='2025-01-01';
            UPDATE sources SET expires_at='2025-01-01';
          `);
          expect(runCleanup(fixture, coordination)).toMatchObject({
            result: "success",
            deletedProjectsScrubbed: 1,
            cleanupBacklog: { count: 2 },
          });
          expect(readFileSync(extra.path)).toEqual(extra.bytes);
          expect(readFileSync(fixture.sourcePath)).toEqual(input);
          expect(readFileSync(join(storageRoot, fontPath)).equals(bytes)).toBe(
            true,
          );
          expect(database.jobs.get(jobId)?.status).toBe("succeeded");
          await paused.finish();
          expect(await active()).toBe(false);
        } finally {
          await paused.stop();
        }

        expect(runCleanup(fixture, coordination)).toMatchObject({
          result: "success",
          artifactsDeleted: 1,
          sourcesDeleted: 2,
        });
        expect(existsSync(extra.path)).toBe(false);
        expect(existsSync(fixture.sourcePath)).toBe(false);
        expect(existsSync(join(storageRoot, fontPath))).toBe(false);
        expect(existsSync(join(storageRoot, storage))).toBe(false);
        expect(database.jobs.get(jobId)?.status).toBe("deleted");
        const restored = runRestore(fixture, backupArchive(fixture));
        expect(restored.status, restored.stderr).toBe(0);
        expect(JSON.parse(restored.stdout)).toMatchObject({
          projectSourceCount: 2,
          projectRevisionCount: 2,
          projectFinalArtifactCount: 3,
        });
        const work = decryptBackup(fixture);
        const recoveredSource = (id: string) =>
          readFileSync(join(work, "project-sources", id, "source.zip"));
        expect(recoveredSource(sourceId)).toEqual(input);
        expect(recoveredSource(extra.sourceId)).toEqual(extra.bytes);
        expect(readFileSync(join(work, fontPath)).equals(bytes)).toBe(true);
        for (const [type, generation, relativePath] of outputs)
          expect(
            readFileSync(
              join(work, storage, String(generation), relativePath),
              "utf8",
            ),
          ).toBe(type === "svg_manifest" ? svgManifest : relativePath);
        for (const [, generation, relativePath] of auxiliary)
          expect(
            existsSync(join(work, storage, String(generation), relativePath)),
          ).toBe(false);
        const copy = new RendererDatabase(join(work, "renderer.sqlite3"));
        try {
          expect(
            new RendererFontStore(copy, work, 2 ** 24, 0).inspect(
              actor.userId,
              font.id,
            ),
          ).toEqual(font);
          expect(
            new ProjectOperations(copy).finalVersion(actor, projectId)
              .finalVersion,
          ).toMatchObject({ jobId, revisionId, sourceId });
        } finally {
          copy.close();
        }
        writeFileSync(join(work, storage, "1", "result.pdf"), "RESULT.pdf");
        const tampered = runRestore(fixture, encryptBackup(fixture, work));
        expect(tampered.status).toBe(1);
        expect(tampered.stderr).toContain(
          "Project final artifact backup file is invalid",
        );
      } finally {
        database.close();
      }
    }, 25_000);

    it.each(["symlink", "new ancestor"])(
      "rejects a final SVG directory replaced by a %s during the sibling batch",
      async (replacement) => {
        const { fixture, objectsDirectory } = await finalSvgBackupFixture();
        const temporaryRoot = join(fixture.root, "tmp");
        mkdirSync(temporaryRoot);
        const hook = join(fixture.root, "replace-svg-directory.mjs");
        writeFileSync(
          hook,
          `
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join } from "node:path";
const { stat } = fs;
const objects = join(process.env.STORAGE_ROOT, ${JSON.stringify(objectsDirectory)});
const moved = ${JSON.stringify(join(fixture.root, "moved"))};
const stagingPrefix = join(process.env.TMPDIR, "latex-renderer-backup-");
fs.stat = async (path, ...args) => {
  const result = await stat(path, ...args);
  if (typeof path === "string" && path.startsWith(stagingPrefix) &&
      path.endsWith(${JSON.stringify(`/${objectsDirectory}/math-000001.svg`)})) {
    if (${JSON.stringify(replacement)} === "symlink") {
      await fs.rename(objects, moved);
      await fs.symlink(moved, objects);
    } else {
      // Keep the objects inode in place under a different svg directory.
      const parent = dirname(objects);
      await fs.rename(parent, moved);
      await fs.mkdir(parent);
      await fs.rename(join(moved, "objects"), objects);
    }
  }
  return result;
};
syncBuiltinESMExports();
`,
        );

        const backup = runBackup(fixture, {
          NODE_OPTIONS: `--import=${pathToFileURL(hook).href}`,
          TMPDIR: temporaryRoot,
        });
        expect(backup.status, backup.stderr).toBe(1);
        expect(backup.stderr).toContain(
          `Storage directory changed during backup: ${objectsDirectory}`,
        );
        if (replacement === "new ancestor")
          expect(backup.stderr).toContain(
            `Directory identity differs at ${dirname(objectsDirectory)}`,
          );
        expect(readdirSync(fixture.backupDirectory)).toEqual([]);
        expect(readdirSync(temporaryRoot)).toEqual([]);
      },
    );

    it("reports the storage-relative directory and cause when a final SVG directory is missing", async () => {
      const { fixture, objectsDirectory } = await finalSvgBackupFixture();
      rmSync(join(fixture.storageRoot, objectsDirectory), { recursive: true });

      const backup = runBackup(fixture);
      expect(backup.status, backup.stderr).toBe(1);
      expect(backup.stderr).toContain(
        `Could not open storage directory ${objectsDirectory}:`,
      );
      expect(backup.stderr).toContain("[cause]: Error: ENOENT");
      expect(readdirSync(fixture.backupDirectory)).toEqual([]);
    });

    it.each([
      "missing PDF",
      "missing SVG",
      "changed SVG identity",
      "changed Job input",
    ])(
      "rejects a backup and restore with a %s in the recorded final selection",
      async (kind) => {
        const fixture = backupFixture();
        const database = new RendererDatabase(fixture.databasePath);
        try {
          const jobId = addBackupJob(
            fixture,
            database,
            kind === "missing PDF"
              ? [["pdf", "result.pdf", "PDF"]]
              : [
                  ["pdf", "result.pdf", "PDF"],
                  ["svg_manifest", "svg/manifest.json", svgManifest],
                  ["svg", "svg/objects/math-000001.svg", "<svg/>"],
                ],
          );
          const projects = new ProjectOperations(database);
          const selected = await projects.updateFinalVersion(
            backupActor,
            fixture.projectId,
            {
              expectedSelectionRevision: null,
              target: { revisionId: fixture.revisionId, jobId },
            },
            fixture.storageRoot,
          );
          const backup = runBackup(fixture);
          expect(backup.status, backup.stderr).toBe(0);
          const work = decryptBackup(fixture);
          const corrupt = (db: DatabaseSync) => {
            if (kind === "changed Job input")
              db.prepare("UPDATE jobs SET source_sha256=? WHERE id=?").run(
                "0".repeat(64),
                jobId,
              );
            else if (kind === "changed SVG identity")
              db.prepare(
                "UPDATE artifacts SET id='different_artifact' WHERE job_id=? AND type='svg'",
              ).run(jobId);
            else
              db.prepare("DELETE FROM artifacts WHERE job_id=? AND type=?").run(
                jobId,
                kind === "missing PDF" ? "pdf" : "svg",
              );
          };
          corrupt(database.raw);
          expect(projects.finalVersion(backupActor, fixture.projectId)).toEqual(
            selected,
          );
          const rejected = runBackup(fixture);
          expect(rejected.status).toBe(1);
          expect(rejected.stderr).toContain(
            "Project final artifact selection is incomplete or changed",
          );
          expect(readdirSync(fixture.backupDirectory)).toHaveLength(1);

          // Make the archive self-consistent with the damaged live rows. The
          // independently recorded selection must still make restore fail.
          const snapshot = join(work, "renderer.sqlite3");
          const copy = new DatabaseSync(snapshot);
          try {
            corrupt(copy);
          } finally {
            copy.close();
          }
          const manifest = JSON.parse(
            readFileSync(join(work, "manifest.json"), "utf8"),
          ) as BackupManifest & {
            artifactsIncluded: boolean;
            projectFinalArtifacts: {
              relativePath: string;
              storagePath: string;
            }[];
          };
          const removed =
            kind === "missing PDF"
              ? "result.pdf"
              : "svg/objects/math-000001.svg";
          if (kind === "missing PDF" || kind === "missing SVG") {
            const artifact = manifest.projectFinalArtifacts.find(
              ({ relativePath }) => relativePath === removed,
            );
            if (!artifact) throw new Error("Missing test artifact in manifest");
            const artifactPath = join(work, artifact.storagePath);
            rmSync(artifactPath);
            for (
              let directory = dirname(artifactPath);
              directory !== work && readdirSync(directory).length === 0;
              directory = dirname(directory)
            )
              rmdirSync(directory);
            manifest.projectFinalArtifacts =
              manifest.projectFinalArtifacts.filter(
                ({ relativePath }) => relativePath !== removed,
              );
            manifest.artifactsIncluded =
              manifest.projectFinalArtifacts.length !== 0;
          }
          const bytes = readFileSync(snapshot);
          manifest.database = {
            ...manifest.database,
            size: bytes.length,
            sha256: createHash("sha256").update(bytes).digest("hex"),
          };
          writeFileSync(join(work, "manifest.json"), JSON.stringify(manifest));
          const restored = runRestore(fixture, encryptBackup(fixture, work));
          expect(restored.status).toBe(1);
          expect(restored.stderr).toContain(
            "Project final artifact selection is incomplete or changed",
          );
        } finally {
          database.close();
        }
      },
    );

    it("regenerates eager and on-demand previews for a restored final", async () => {
      const fixture = backupFixture();
      const database = new RendererDatabase(fixture.databasePath);
      const image = `sha256:${"0".repeat(64)}`;
      let jobId: string;
      try {
        jobId = addBackupJob(fixture, database, [
          ["pdf", "result.pdf", "%PDF-1.7\n%%EOF\n"],
          ["preview", "previews/page-1.png", "old eager preview"],
          ["preview", "previews/page-2.png", "old on-demand preview"],
        ]);
        const pdf = database.artifacts.getDownloadable(jobId, "result.pdf");
        const eager = database.artifacts.getDownloadable(
          jobId,
          "previews/page-1.png",
        );
        if (!pdf || !eager)
          throw new Error("Missing preview fixture artifacts");
        const now = new Date().toISOString();
        database.previews.register({
          job_id: jobId,
          pdf_artifact_id: pdf.id,
          pdf_sha256: pdf.sha256,
          page_count: 2,
          runtime_image: image,
          created_at: now,
        });
        database.previews.request(jobId, 2, now);
        database.previews.request(
          jobId,
          2,
          now,
          {},
          { mode: "dpi", value: 300 },
        );
        const request = database.previews.claim("original-worker", now);
        if (!request) throw new Error("Missing original preview request");
        expect(database.previews.finish(request, "original-worker", now)).toBe(
          true,
        );
        expect(database.previews.get(jobId, 1)).toBeUndefined();
        database.artifacts.createLease({
          id: "eager-download",
          jobId,
          artifactId: eager.id,
          createdAt: now,
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        });
        await new ProjectOperations(database).updateFinalVersion(
          backupActor,
          fixture.projectId,
          {
            expectedSelectionRevision: null,
            target: { revisionId: fixture.revisionId, jobId },
          },
          fixture.storageRoot,
        );
        database.settings.upsert(
          "lockdown_generation",
          "backup-stop",
          "system",
          now,
        );
        database.settings.upsert(
          "admin_notification_sequence",
          17,
          "system",
          now,
        );
        database.settings.upsert(
          "admin_notifications",
          { versions: { storage_low: 17 }, entries: [] },
          "system",
          now,
        );
        const backup = runBackup(fixture);
        expect(backup.status, backup.stderr).toBe(0);
        expect(database.artifacts.listDownloadable(jobId)).toHaveLength(3);
        expect(database.previews.get(jobId, 2)?.status).toBe("succeeded");
      } finally {
        database.close();
      }

      const verified = runRestore(fixture, backupArchive(fixture));
      expect(verified.status, verified.stderr).toBe(0);
      const storageRoot = decryptBackup(fixture);
      const databasePath = join(storageRoot, "renderer.sqlite3");
      const restored = new RendererDatabase(databasePath);
      const convert = vi
        .spyOn(rendererStage, "runRendererStage")
        .mockImplementation((_db, _config, _job, _input, output, options) => {
          const directory = join(output, "previews");
          mkdirSync(directory, { recursive: true });
          writeFileSync(
            join(directory, `page-${options.page}.png`),
            previewPng,
          );
          return Promise.resolve({ exitCode: 0, timedOut: false, stderr: "" });
        });
      try {
        vi.stubEnv("DATABASE_PATH", databasePath);
        vi.stubEnv("STORAGE_ROOT", storageRoot);
        vi.stubEnv("RENDERER_IMAGE", image);
        vi.stubEnv("RENDERER_SECCOMP_PROFILE", "preview-test");
        const config = { ...loadWorkerConfig(), minFreeStorageBytes: 0 };
        expect(restored.settings.value("lockdown_generation", "")).toBe(
          "backup-stop",
        );
        expect(restored.settings.value("admin_notification_sequence", 0)).toBe(
          17,
        );
        expect(restored.settings.value("admin_notifications", null)).toEqual({
          versions: { storage_low: 17 },
          entries: [],
        });
        expect(
          restored.previews.get(jobId, 2, { mode: "dpi", value: 300 }),
        ).toBeUndefined();
        expect(restored.previews.resultMetadata(jobId, {})).toMatchObject({
          document: { page_count: 2 },
          recovery: { page: 1, state: "missing" },
        });
        for (const page of [1, 2]) {
          const path = `previews/page-${page}.png`;
          expect(
            restored.artifacts.getDownloadable(jobId, path),
          ).toBeUndefined();
          const now = new Date().toISOString();
          restored.transaction(() =>
            restored.previews.request(jobId, page, now),
          );
          const request = restored.transaction(() =>
            restored.previews.claim(config.workerId, now),
          );
          if (!request)
            throw new Error(
              `Missing restored preview request for page ${page}`,
            );
          expect(request).toMatchObject({ page, attempt: 1 });
          await processPreview(restored, config, request);
          expect(restored.previews.get(jobId, page)?.status).toBe("succeeded");
          const artifact = restored.artifacts.getDownloadable(jobId, path);
          if (!artifact)
            throw new Error(`Missing regenerated preview for page ${page}`);
          expect(
            readFileSync(artifactStoragePath(storageRoot, artifact)),
          ).toEqual(previewPng);
        }
        expect(convert).toHaveBeenCalledTimes(2);
      } finally {
        vi.unstubAllEnvs();
        convert.mockRestore();
        restored.close();
      }
    }, 20_000);

    it("restores quota after dropping unarchived outputs and Draft source maps", async () => {
      const fixture = backupFixture();
      const database = new RendererDatabase(fixture.databasePath);
      const finalFiles = [
        ["pdf", "result.pdf", "final PDF"],
        ["svg_manifest", "svg/manifest.json", svgManifest],
        ["svg", "svg/objects/math-000001.svg", "<svg/>"],
      ] as const;
      const retainedBytes = finalFiles.reduce(
        (bytes, [, , content]) => bytes + Buffer.byteLength(content),
        0,
      );
      const requestedBytes = 100;
      const sourceBytes = statSync(fixture.sourcePath).size;
      const maxUserStorageBytes = sourceBytes + retainedBytes + requestedBytes;
      let finalId: string;
      let draftId: string;
      let draftPdfId: string;
      let serviceAccountId: string;
      const checkAdmission = (db: RendererDatabase) =>
        assertRenderAdmission(
          db,
          { userId: backupActor.userId, serviceAccountId },
          { maxQueueLength: 20, maxUserStorageBytes },
          requestedBytes,
        );
      try {
        serviceAccountId = database.webPrincipals.ensure(
          backupActor.userId,
        ).service_account_id;
        const log = "omitted compile log";
        const draftPdf = "omitted Draft PDF";
        finalId = addBackupJob(fixture, database, [
          ...finalFiles,
          ["log", "compile.log", log],
        ]);
        draftId = addBackupJob(
          fixture,
          database,
          [["pdf", "result.pdf", draftPdf]],
          undefined,
          `job_${"c".repeat(32)}`,
        );
        database.raw
          .prepare(
            "UPDATE jobs SET project_revision_id=NULL,source_id=NULL,source_size=0 WHERE id=?",
          )
          .run(draftId);
        database.raw
          .prepare(
            "INSERT INTO job_draft_inputs(job_id,project_id,draft_version) VALUES (?,?,1)",
          )
          .run(draftId, fixture.projectId);
        const pdf = database.artifacts.recordedPdf(draftId);
        if (!pdf) throw new Error("Missing Draft PDF");
        draftPdfId = pdf.id;
        const paths = ["main.tex", "chapter.tex"];
        database.transaction(() =>
          database.artifacts.recordSourceMap(
            draftPdfId,
            "a".repeat(64),
            1,
            paths,
          ),
        );
        const charge = database.raw.prepare(
          "UPDATE jobs SET output_size=? WHERE id=?",
        );
        charge.run(retainedBytes + Buffer.byteLength(log), finalId);
        charge.run(Buffer.byteLength(draftPdf) + 1, draftId);
        await new ProjectOperations(database).updateFinalVersion(
          backupActor,
          fixture.projectId,
          {
            expectedSelectionRevision: null,
            target: { revisionId: fixture.revisionId, jobId: finalId },
          },
          fixture.storageRoot,
        );
        expect(() => checkAdmission(database)).toThrow(
          expect.objectContaining({ code: "USER_STORAGE_QUOTA" }),
        );
        const backup = runBackup(fixture);
        expect(backup.status, backup.stderr).toBe(0);
        expect(database.jobs.get(finalId)?.output_size).toBe(
          retainedBytes + Buffer.byteLength(log),
        );
        expect(database.jobs.get(draftId)?.output_size).toBe(
          Buffer.byteLength(draftPdf) + 1,
        );
        expect(database.artifacts.sourceMap(pdf)?.paths).toEqual(paths);
      } finally {
        database.close();
      }

      const verified = runRestore(fixture, backupArchive(fixture));
      expect(verified.status, verified.stderr).toBe(0);
      const restored = new RendererDatabase(
        join(decryptBackup(fixture), "renderer.sqlite3"),
      );
      try {
        expect(restored.jobs.get(finalId)?.output_size).toBe(retainedBytes);
        expect(restored.jobs.get(draftId)?.output_size).toBe(0);
        expect(
          restored.raw
            .prepare("SELECT 1 FROM pdf_source_maps WHERE artifact_id=?")
            .get(draftPdfId),
        ).toBeUndefined();
        expect(
          restored.jobs.storageBreakdownForUser(backupActor.userId),
        ).toMatchObject({
          outputBytes: retainedBytes,
          totalBytes: sourceBytes + retainedBytes,
        });
        expect(() => checkAdmission(restored)).not.toThrow();
      } finally {
        restored.close();
      }
    }, 20_000);

    it("downloads a freshly marked final after restoring into empty storage", async () => {
      const fixture = backupFixture();
      const database = new RendererDatabase(fixture.databasePath);
      let token: string;
      let jobId: string;
      const pdf = "%PDF-1.7\nBackup download fixture\n%%EOF\n";
      const pepper = new Map([["v1", Buffer.alloc(32, 1)]]);
      try {
        database.raw
          .prepare(
            "UPDATE users SET status='active',access_subject='subject' WHERE id=?",
          )
          .run(backupActor.userId);
        const keys = new ApiKeyService(database, pepper, "v1");
        const key = keys.create("render");
        token = key.token;
        jobId = addBackupJob(
          fixture,
          database,
          [
            ["pdf", "result.pdf", pdf],
            ["log", "compile.log", "not in the archive"],
            ["errors", "errors.json", "[]"],
            ["preview", "previews/page-1.png", "not in the archive"],
          ],
          key,
        );
        await new ProjectOperations(database).updateFinalVersion(
          backupActor,
          fixture.projectId,
          {
            expectedSelectionRevision: null,
            target: { revisionId: fixture.revisionId, jobId },
          },
          fixture.storageRoot,
        );
        expect(database.artifacts.listDownloadable(jobId)).toHaveLength(4);
        const backup = runBackup(fixture);
        expect(backup.status, backup.stderr).toBe(0);
        expect(database.artifacts.listDownloadable(jobId)).toHaveLength(4);
      } finally {
        database.close();
      }

      const verified = runRestore(fixture, backupArchive(fixture));
      expect(verified.status, verified.stderr).toBe(0);
      const storageRoot = decryptBackup(fixture);
      const restored = new RendererDatabase(
        join(storageRoot, "renderer.sqlite3"),
      );
      const tickets = new TicketService(
        restored,
        "latex-renderer",
        "latex-render",
        { kid: "v1", secret: Buffer.alloc(32, 9) },
        [],
      );
      const apiKeys = new ApiKeyService(restored, pepper, "v1");
      const deps = {
        database: restored,
        storageRoot,
        tickets,
        apiKeys,
        ...DEFAULT_RESOURCE_LIMITS,
        minFreeStorageBytes: 0,
        artifactRetentionHours: 24,
        rendererVersion: "test",
        maxQueueLength: 20,
        maxUserStorageBytes: 10 * 1024 * 1024,
        maxOutputBytes: 1024 * 1024,
      };
      const renderer = createRendererApp(deps);
      const server = createServer();
      try {
        server.listen(0, "127.0.0.1");
        await once(server, "listening");
        const address = server.address();
        if (!address || typeof address === "string")
          throw new Error("Missing fixture port");
        const origin = `http://127.0.0.1:${address.port}`;
        const internal = createInternalApp({
          ...deps,
          rendererPublicUrl: origin,
        });
        server.on("request", (incoming, outgoing) => {
          const path = incoming.url ?? "/";
          const method = incoming.method ?? "GET";
          const route = gatewayRoute(path, method);
          const upstreamPath =
            typeof route === "object" ? route.upstreamPath : undefined;
          const request = new Request(new URL(upstreamPath ?? path, origin), {
            method,
            headers: new Headers(incoming.headers as Record<string, string>),
          });
          void Promise.resolve(
            (upstreamPath === undefined ? renderer : internal).fetch(request),
          )
            .then(async (response) => {
              outgoing.writeHead(
                response.status,
                Object.fromEntries(response.headers),
              );
              if (response.body)
                await pipeline(
                  Readable.fromWeb(
                    response.body as Parameters<typeof Readable.fromWeb>[0],
                  ),
                  outgoing,
                );
              else outgoing.end();
            })
            .catch((error: unknown) =>
              outgoing.destroy(error instanceof Error ? error : undefined),
            );
        });
        const output = join(fixture.root, "download");
        const { stdout } = await promisify(execFile)(
          process.execPath,
          [
            "apps/cli/dist/index.js",
            "--json",
            "jobs",
            "download",
            jobId,
            "--output",
            output,
          ],
          {
            timeout: 15_000,
            env: {
              ...process.env,
              N624_LATEX_COMMAND: "1",
              LATEX_RENDER_BASE_URL: origin,
              LATEX_RENDER_API_KEY: token,
              LATEX_RENDER_RENDERER_URL: undefined,
              LATEX_RENDER_GATEWAY_URL: undefined,
              LATEX_RENDER_PROFILE: undefined,
            },
          },
        );
        expect(JSON.parse(stdout)).toMatchObject({
          success: true,
          command: "jobs.download",
        });
        expect(readFileSync(join(output, "result.pdf"), "utf8")).toBe(pdf);
        expect(readdirSync(output).sort()).toEqual(["job.json", "result.pdf"]);

        const access = {
          verify: () =>
            Promise.resolve({
              subject: "subject",
              payload: { sub: "subject" },
            }),
        } as unknown as AccessJwtVerifier;
        const admin = createAdminApp({
          ...deps,
          browserAuth: legacyTestBrowserAuth(restored, access),
          deploymentMode: "cloudflare",
          publicOrigin: origin,
          allowedOrigins: new Set(),
          writeEnabled: true,
          environmentRoot: storageRoot,
          activeTicketKid: "v1",
          verificationTicketKids: [],
          renderTickets: { tickets, rendererPublicUrl: origin },
        });
        const archived = await admin.request(
          `/app/api/v1/jobs/${jobId}/archive`,
          {
            headers: { "Cf-Access-Jwt-Assertion": "test" },
          },
        );
        expect(archived.status).toBe(200);
        const zip = Buffer.from(await archived.arrayBuffer());
        const entries = await readZipBytes(zip);
        expect(entries.get("result.pdf")).toEqual(Buffer.from(pdf));
        expect(entries.has("manifest.json")).toBe(true);
        for (const name of [
          "compile.log",
          "errors.json",
          "previews/page-1.png",
        ])
          expect(entries.has(name)).toBe(false);
      } finally {
        await new Promise<void>((done) => {
          server.close(() => done());
          server.closeAllConnections();
        });
        restored.close();
      }
    }, 25_000);

    it("restores the surviving revision history and PDF review after explicit cleanup", async () => {
      const fixture = backupFixture();
      const { projectId } = fixture;
      const userId = "user_backup_owner";
      const identity = {
        userId,
        scopes: ["mcp:read", "mcp:render", "mcp:delete"] as const,
      };
      const actor = { type: "user", id: userId, userId };
      const origin = "https://latex.example.test";
      const service = (db: RendererDatabase, storage: string) =>
        new RemoteRenderService(
          db,
          storage,
          "renderer:test",
          origin,
          20,
          256 * 1024 * 1024, // Render admission reserves the 200 MiB output limit.
        );
      let reviewed: { id: string; sourceId: string };
      let discarded: { id: string; sourceId: string };
      let secondParentId: string;
      let review: ReturnType<RemoteRenderService["recordProjectPdfReview"]>;
      const baseCondition = {
        kind: "preserve",
        basis: "user_specified",
        text: "Preserve the math",
      } as const;
      const revisedCondition = {
        ...baseCondition,
        text: "Preserve the math and layout",
      };
      const database = new RendererDatabase(fixture.databasePath);
      try {
        database.raw
          .prepare("UPDATE users SET status='active' WHERE id=?")
          .run(userId);
        const renders = service(database, fixture.storageRoot);
        const addRevision = async (text: string) => {
          const source = await renders.createSource(identity, [
            { path: "main.tex", text },
          ]);
          return renders.attachProjectRevision(identity, {
            projectId,
            sourceId: source.id,
            entrypoint: "main.tex",
            displayName: text,
            originalFilename: "main.tex",
            outputs: ["pdf"],
          });
        };
        secondParentId = (await addRevision("Second parent")).id;
        discarded = await addRevision("Discarded draft");
        reviewed = await addRevision("Reviewed version");
        await addRevision("Later version");
        const state = new ProjectDocumentState(database);
        const recordPath = (
          parentRevisionId: string,
          draftVersion: number,
          conditionsVersion: number,
          description: string,
        ) =>
          database.transaction(() =>
            state.recordRevisionChange(actor, {
              projectId,
              revisionId: reviewed.id,
              parentRevisionId,
              draftVersion,
              conditionsVersion,
              description,
            }),
          );
        renders.updateProjectDocumentConditions(identity, projectId, 0, [
          baseCondition,
        ]);
        recordPath(fixture.revisionId, 2, 1, "From first parent");
        renders.updateProjectDocumentConditions(identity, projectId, 1, [
          revisedCondition,
        ]);
        recordPath(secondParentId, 4, 2, "From second parent");
        renders.adoptProjectRevision(identity, projectId, reviewed.id, null);
        const job = await renders.renderProjectRevision(
          identity,
          projectId,
          reviewed.id,
        );
        const pdf = Buffer.from("%PDF-1.7\nBackup review fixture\n%%EOF\n");
        const completedAt = new Date().toISOString();
        const pdfSha256 = createHash("sha256").update(pdf).digest("hex");
        database.raw
          .prepare(
            "UPDATE jobs SET status='succeeded',completed_at=?,runtime_digest=? WHERE id=?",
          )
          .run(completedAt, "sha256:" + "f".repeat(64), job.id);
        database.artifacts.insert({
          id: "artifact_backup_review",
          job_id: job.id,
          type: "pdf",
          relative_path: "result.pdf",
          size: pdf.length,
          sha256: pdfSha256,
          created_at: completedAt,
        });
        review = renders.recordProjectPdfReview(identity, projectId, {
          revisionId: reviewed.id,
          jobId: job.id,
          pdfSha256,
          conditionsVersion: 1,
          checks: [{ type: "visual", status: "not_checked" }],
          guideVersion: null,
        });
        const selection = [discarded.id];
        const plan = renders.planRevisionCleanup(
          identity,
          projectId,
          selection,
        );
        expect(
          await renders.applyRevisionCleanup(
            identity,
            projectId,
            selection,
            plan.planHash,
          ),
        ).toMatchObject({ removed: selection });
      } finally {
        database.close();
      }

      const backedUp = runBackup(fixture);
      expect(backedUp.status, backedUp.stderr).toBe(0);
      const verified = runRestore(fixture, backupArchive(fixture));
      expect(verified.status, verified.stderr).toBe(0);
      const work = decryptBackup(fixture);
      const restored = new RendererDatabase(join(work, "renderer.sqlite3"));
      try {
        // The archive stores Source bundles under project-sources.
        expect(
          restored.projects.revisionOwned(discarded.id, userId),
        ).toBeUndefined();
        expect(
          existsSync(
            join(work, "project-sources", discarded.sourceId, "source.zip"),
          ),
        ).toBe(false);
        expect(
          restored.raw
            .prepare(
              "SELECT metadata_json FROM audit_logs WHERE action='project.revisions_removed' AND target_id=?",
            )
            .get(projectId),
        ).toMatchObject({
          metadata_json: JSON.stringify({ revisions: [discarded.id] }),
        });
        expect(restored.raw.prepare("PRAGMA foreign_key_check").all()).toEqual(
          [],
        );
        const storage = join(work, "restored-storage");
        mkdirSync(storage);
        renameSync(join(work, "project-sources"), join(storage, "sources"));
        const handler = createRemoteMcpHandler(
          service(restored, storage),
          "0.2.0",
        );
        const resource = new URL("/mcp", origin);
        let id = 0;
        const call = async (name: string, args: Record<string, unknown>) => {
          const response = await handler.fetch(
            new Request(resource, {
              method: "POST",
              headers: {
                Accept: "application/json, text/event-stream",
                "Content-Type": "application/json",
                "MCP-Protocol-Version": "2025-06-18",
              },
              body: JSON.stringify({
                jsonrpc: "2.0",
                id: ++id,
                method: "tools/call",
                params: { name, arguments: { projectId, ...args } },
              }),
            }),
            {
              authInfo: {
                token: "fixture",
                clientId: "backup-test",
                scopes: [...identity.scopes],
                resource,
                extra: { userId },
              },
            },
          );
          expect(response.status).toBe(200);
          const wire = await response.text();
          const json = response.headers
            .get("Content-Type")
            ?.includes("text/event-stream")
            ? wire
                .split(/\r?\n/)
                .find((line) => line.startsWith("data: "))
                ?.slice(6)
            : wire;
          if (!json) throw new Error("Missing restored MCP response");
          const parsed = JSON.parse(json) as {
            result?: {
              structuredContent?: { success?: boolean; result?: unknown };
            };
          };
          expect(parsed.result?.structuredContent?.success).toBe(true);
          return parsed.result?.structuredContent?.result;
        };
        expect(
          await call("get_project_document_state", {
            conditionsVersion: 1,
            history: { revisionId: reviewed.id },
          }),
        ).toMatchObject({
          conditions: { version: 1, entries: [baseCondition] },
          adoptedRevisionId: reviewed.id,
          revisionChanges: {
            items: expect.arrayContaining([
              expect.objectContaining({
                parentRevisionId: fixture.revisionId,
                draftVersion: 2,
                conditionsVersion: 1,
                description: "From first parent",
              }),
              expect.objectContaining({
                parentRevisionId: secondParentId,
                draftVersion: 4,
                conditionsVersion: 2,
                description: "From second parent",
              }),
            ]) as unknown,
            nextOffset: null,
          },
        });
        expect(await call("get_project_document_state", {})).toMatchObject({
          conditions: { version: 2, entries: [revisedCondition] },
        });
        expect(await call("list_project_pdf_reviews", {})).toMatchObject({
          items: [review],
          nextOffset: null,
        });
        expect(
          await call("get_project_revision_file", {
            revisionId: reviewed.id,
            path: "main.tex",
          }),
        ).toMatchObject({
          revisionId: reviewed.id,
          sourceId: reviewed.sourceId,
          text: "Reviewed version",
        });
        expect(
          await call("plan_project_revision_cleanup", {
            revisionIds: [reviewed.id],
          }),
        ).toMatchObject({
          estimatedSourceBytes: 0,
          entries: [
            {
              revisionId: reviewed.id,
              reasons: expect.arrayContaining([
                "adopted",
                "reviewed",
              ]) as unknown,
            },
          ],
        });
      } finally {
        restored.close();
      }
    }, 20_000);

    function failedEncryptionPath(fixture: ReturnType<typeof backupFixture>) {
      const bin = join(fixture.root, "failure-bin");
      mkdirSync(bin);
      const executable = join(bin, "age");
      writeFileSync(
        executable,
        '#!/bin/sh\necho "ENOSPC timeout bad key /private/age1secret" >&2\nwhile [ "$#" -gt 0 ]; do if [ "$1" = -o ]; then shift; printf partial > "$1"; exit 1; fi; shift; done\nexit 1\n',
        { mode: 0o700 },
      );
      return `${bin}:${process.env.PATH ?? ""}`;
    }

    it("does not publish or retain partially encrypted backups on encryption failure", () => {
      const fixture = backupFixture();
      const retained = join(fixture.backupDirectory, "existing.tar.age");
      writeFileSync(retained, "existing-valid-backup");
      const result = runBackup(fixture, {
        PATH: failedEncryptionPath(fixture),
      });
      expect(result.status).not.toBe(0);
      expect(readdirSync(fixture.backupDirectory)).toEqual([
        "existing.tar.age",
      ]);
      expect(readFileSync(retained, "utf8")).toBe("existing-valid-backup");
    });

    function verifiedGeneration() {
      const fixture = backupFixture();
      const { root, backupDirectory } = fixture;
      const work = join(root, "work");
      const state = join(root, "verification");
      mkdirSync(work);
      mkdirSync(state);
      copyFileSync(fixture.identity, join(state, "age-identity"));
      const receipt = join(state, "latest.json");
      const environment = {
        TMPDIR: work,
        CREDENTIALS_DIRECTORY: state,
        BACKUP_SOURCE_COORDINATION_DIR: "",
        BACKUP_PREFLIGHT_PROFILE: "",
        NODE_OPTIONS: "--import=./tests/fixtures/backup-verification.mjs",
      };
      const verify = (overrides: NodeJS.ProcessEnv = {}) =>
        spawnSync(
          process.execPath,
          ["deploy/scripts/backup-control.mjs", "verify-latest"],
          {
            encoding: "utf8",
            timeout: 15000,
            env: {
              ...environment,
              BACKUP_DIRECTORY: backupDirectory,
              ...overrides,
            },
          },
        );
      const created = runBackup(fixture, environment);
      expect(created.status, created.stderr).toBe(0);
      // Fix the order of generations independently of the clock.
      const name = "latex-renderer-2025-01-01T00-00-00.000Z.tar.age";
      const archive = join(backupDirectory, name);
      renameSync(backupArchive(fixture), archive);
      const bytes = readFileSync(archive);
      const verified = verify();
      expect(verified.status, verified.stderr).toBe(0);
      expect(verified.stdout.match(/restore_test\.completed/g)).toHaveLength(1);
      expect(verified.stderr).not.toContain("restore_test.completed");
      expect(JSON.parse(verified.stdout)).toMatchObject({
        event: "restore_test.completed",
        projectSourceCount: 1,
      });
      const record = readFileSync(receipt, "utf8");
      expect(JSON.parse(record)).toMatchObject({ archive: name });
      function checkPrevious() {
        expect(readFileSync(receipt, "utf8")).toBe(record);
        expect(readdirSync(state).sort()).toEqual([
          "age-identity",
          "latest.json",
        ]);
        expect(readFileSync(archive).equals(bytes)).toBe(true);
        expect(readdirSync(work)).toEqual([]);
        const restored = runRestore(fixture, archive, { TMPDIR: work });
        expect(restored.status, restored.stderr).toBe(0);
        expect(verified.stdout).toBe(restored.stdout);
        expect(JSON.parse(restored.stdout)).toMatchObject({
          event: "restore_test.completed",
          projectSourceCount: 1,
        });
      }
      return { fixture, environment, name, receipt, verify, checkPrevious };
    }

    it.each([
      ["creation", "Could not back up Project Source", "mismatch"],
      ["changed", "content does not match", "mismatch"],
      ["encryption", "age failed", "other"],
      ["recipient", "age failed", "key"],
      ["publication", "ENOSPC publishing backup", "insufficient_space"],
      ["collision", "EEXIST publishing backup", "conflict"],
      ["timeout", "ETIMEDOUT publishing backup", "timeout"],
    ])(
      "reports %s failure and keeps the last verified generation",
      (stage, error, reason) => {
        const { fixture, environment, name, checkPrevious } =
          verifiedGeneration();
        const coordination = join(fixture.root, "coordination");
        mkdirSync(coordination);
        if (stage === "creation") rmSync(fixture.sourcePath);
        if (stage === "changed")
          writeFileSync(
            fixture.sourcePath,
            Buffer.alloc(statSync(fixture.sourcePath).size),
          );
        const invocationId = "a".repeat(32);
        const result = runBackup(fixture, {
          ...environment,
          INVOCATION_ID: invocationId,
          BACKUP_SOURCE_COORDINATION_DIR: coordination,
          ...(stage === "recipient" && {
            BACKUP_AGE_RECIPIENT_FILE: join(fixture.root, "missing-recipient"),
          }),
          ...(stage === "encryption" && {
            PATH: failedEncryptionPath(fixture),
          }),
          ...(stage === "publication" && { FAIL_BACKUP_LINK: "ENOSPC" }),
          ...(stage === "collision" && { FAIL_BACKUP_LINK: "EEXIST" }),
          ...(stage === "timeout" && { FAIL_BACKUP_LINK: "ETIMEDOUT" }),
        });
        expect(result.status, result.stderr).toBe(1);
        expect(result.stderr).toContain(error);
        const path = backupRecords(coordination);
        expect(statSync(path).mode & 0o777).toBe(0o640);
        expect(readWorkRecords(path).backupFailure).toEqual({
          invocationId,
          reason,
        });
        expect(readFileSync(path, "utf8")).not.toContain(fixture.root);
        expect(readFileSync(path, "utf8")).not.toContain("age1secret");
        expect(result.stdout).not.toMatch(
          /backup\.completed|backup\.retention/,
        );
        expect(leaseFiles(coordination)).toEqual(["snapshot.lock"]);
        expect(readdirSync(fixture.backupDirectory)).toEqual([name]);
        checkPrevious();
      },
      30000,
    );

    it.each([
      ["upload", ["--create-only"]],
      ["upload", []],
      ["publication", ["--create-only"]],
    ] as const)(
      "keeps the failure and prunes local archives only after creation completes, on %s failure with %j",
      async (stage, args) => {
        const { fixture, environment, name, receipt, checkPrevious } =
          verifiedGeneration();
        const limits = {
          maxAgeDays: 36_500,
          maxGenerations: 2,
          maxTotalBytes: Number.MAX_SAFE_INTEGER,
        };
        const database = new RendererDatabase(fixture.databasePath);
        try {
          const confirmedAt = new Date().toISOString();
          database.settings.upsert(
            backupRetentionSettingKey,
            {
              ...limits,
              confirmedAt,
              confirmedBy: "owner",
              previewToken: backupRetentionPreviewToken(limits, { delete: [] }),
            },
            backupActor.userId,
            confirmedAt,
          );
        } finally {
          database.close();
        }
        const state = join(dirname(receipt), "retention.json");
        const activated = await runPostBackupRetention({
          databasePath: fixture.databasePath,
          directory: fixture.backupDirectory,
          receiptPath: receipt,
          log: () => {},
          writeState: (path, run) => {
            writeFileSync(path, JSON.stringify(run), { mode: 0o640 });
            return Promise.resolve();
          },
        });
        expect(activated).toMatchObject({ status: "succeeded", deleted: [] });
        const unverified = [
          "latex-renderer-2025-01-02T00-00-00.000Z.tar.age",
          "latex-renderer-2025-01-03T00-00-00.000Z.tar.age",
        ];
        for (const copy of unverified)
          copyFileSync(
            join(fixture.backupDirectory, name),
            join(fixture.backupDirectory, copy),
          );
        // The installed state belongs to root.
        const rootState = `
          import fs from "node:fs/promises";
          import { syncBuiltinESMExports } from "node:module";
          const { lstat } = fs;
          fs.lstat = async (path, ...args) => {
            const info = await lstat(path, ...args);
            if (${JSON.stringify([receipt, state])}.includes(path)) info.uid = 0;
            return info;
          };
          syncBuiltinESMExports();
        `;
        const coordination = join(fixture.root, "coordination");
        mkdirSync(coordination);
        const invocationId = "a".repeat(32);
        const result = runBackup(
          fixture,
          {
            ...environment,
            NODE_OPTIONS: `${environment.NODE_OPTIONS} --import=data:text/javascript,${encodeURIComponent(rootState)}`,
            INVOCATION_ID: invocationId,
            BACKUP_SOURCE_COORDINATION_DIR: coordination,
            ...(stage === "upload"
              ? { BACKUP_UPLOAD_EXECUTABLE: "/bin/false" }
              : { FAIL_BACKUP_LINK: "ENOSPC" }),
          },
          undefined,
          undefined,
          [...args],
        );
        expect(result.status, result.stderr).toBe(1);
        expect(result.stdout).toBe("");
        const records = readWorkRecords(backupRecords(coordination));
        if (stage === "upload" && args.length > 0) {
          expect(records.backup?.archiveReady?.invocationId).toBe(invocationId);
          expect(readdirSync(fixture.backupDirectory)).toContain(
            records.backup?.archiveReady?.archive,
          );
        } else expect(records.backup?.archiveReady).toBeUndefined();
        expect(records).toMatchObject({
          backup: { state: "finished" },
          backupFailure: {
            invocationId,
            reason: stage === "upload" ? "other" : "insufficient_space",
          },
        });
        const remaining = readdirSync(fixture.backupDirectory).sort();
        if (stage === "upload") {
          expect(result.stderr).toContain("/bin/false failed");
          // The new archive and the last verified one fill both generations.
          expect(remaining).toHaveLength(2);
          expect(remaining).toContain(name);
          for (const copy of unverified) expect(remaining).not.toContain(copy);
        } else {
          expect(result.stderr).not.toContain("backup.retention");
          expect(remaining).toEqual([name, ...unverified]);
        }
        rmSync(state);
        checkPrevious();
      },
      30000,
    );

    it("fails verify-latest when the check passes but ENOSPC prevents recording it", () => {
      const { fixture, name, verify, checkPrevious } = verifiedGeneration();
      const newer = "latex-renderer-2025-01-02T00-00-00.000Z.tar.age";
      copyFileSync(
        join(fixture.backupDirectory, name),
        join(fixture.backupDirectory, newer),
      );
      const failed = verify({ FAIL_RECEIPT_RENAME: "1" });
      expect(failed.status, failed.stderr).toBe(1);
      expect(failed.stderr).toContain("ENOSPC publishing verification receipt");
      expect(failed.stdout).not.toContain("restore_test.completed");
      expect(failed.stderr).not.toContain("restore_test.completed");
      checkPrevious();
    }, 30000);

    it.each([
      ["FAIL_CHILD_AFTER_REPORT", "Injected verifier cleanup failure"],
      ["FAIL_ARCHIVE_CLOSE", "Injected archive close failure"],
      ["EXPIRE_RECEIPT", "Backup verification timed out"],
    ])(
      "discards the buffered report on %s",
      (fault, diagnostic) => {
        const { verify, checkPrevious } = verifiedGeneration();
        const failed = verify({ [fault]: "1" });
        expect(failed.status, failed.stderr).toBe(1);
        expect(failed.stderr).toContain(diagnostic);
        if (fault === "FAIL_CHILD_AFTER_REPORT")
          expect(failed.stderr).toContain("Backup verification failed");
        expect(failed.stdout).toBe("");
        expect(failed.stderr).not.toContain("restore_test.completed");
        checkPrevious();
      },
      30000,
    );

    it("keeps the last verified receipt and archive through failed verification and pruning", async () => {
      const { fixture, name, receipt, verify, checkPrevious } =
        verifiedGeneration();
      const directory = fixture.backupDirectory;
      const work = decryptBackup(fixture);
      const source = join(
        work,
        "project-sources",
        fixture.sourceId,
        "source.zip",
      );
      writeFileSync(source, Buffer.alloc(statSync(source).size, 42));
      const bad = "latex-renderer-2025-01-03T00-00-00.000Z.tar.age";
      const middle = "latex-renderer-2025-01-02T00-00-00.000Z.tar.age";
      renameSync(encryptBackup(fixture, work), join(directory, bad));
      writeFileSync(join(directory, middle), "unverified");
      const failed = verify();
      expect(failed.status, failed.stderr).toBe(1);
      expect(failed.stderr).toContain("Project Source backup file is invalid");
      expect(failed.stdout).not.toContain("restore_test.completed");
      expect(failed.stderr).not.toContain("restore_test.completed");
      const last = await readVerificationReceipt(receipt, {
        expectedUid: process.getuid?.(),
      });
      expect(last?.archive).toBe(name);
      const result = await applyBackupRetention({
        directory,
        latestVerifiedArchive: last?.archive,
        policy: { maxAgeDays: 1, maxGenerations: 1, maxTotalBytes: 0 },
        now: new Date("2025-01-04T00:00:00Z"),
      });
      expect(result.protected).toEqual([bad, name]);
      expect(result.deleted).toEqual([middle]);
      expect(readdirSync(directory).sort()).toEqual([name, bad]);
      checkPrevious();
    }, 30000);

    it("reclaims only recognizable staging before preflight, leaving a linked archive intact", () => {
      const fixture = backupFixture();
      const created = runBackup(fixture);
      expect(created.status, created.stderr).toBe(0);
      const archive = backupArchive(fixture);
      const bytes = readFileSync(archive);
      const staged = (suffix: string, mode = 0o700) => {
        const directory = join(
          fixture.backupDirectory,
          `.pending-backup-${suffix}`,
        );
        mkdirSync(directory, { mode });
        return directory;
      };
      const empty = staged("Empty1");
      const linked = staged("Linked");
      linkSync(archive, join(linked, "encrypted.age"));
      const unexpected = staged("Other1");
      writeFileSync(join(unexpected, "operator-file"), "keep");
      const publicMode = staged("Mode01", 0o755);
      const unknown = staged("not-a-generated-suffix");
      const symlink = join(fixture.backupDirectory, ".pending-backup-Link01");
      symlinkSync(unexpected, symlink);
      const linkCandidate = staged("SymAge");
      symlinkSync(archive, join(linkCandidate, "encrypted.age"));

      const capacity = {
        filesystem: "shared",
        temporaryMiB: 0,
        destinationMiB: 0,
      };
      const result = runCapacityCheck(fixture, capacity);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Insufficient space for backup");
      expect(existsSync(empty)).toBe(false);
      expect(existsSync(linked)).toBe(false);
      for (const preserved of [
        unexpected,
        publicMode,
        unknown,
        symlink,
        linkCandidate,
      ])
        expect(existsSync(preserved)).toBe(true);
      expect(readFileSync(archive)).toEqual(bytes);
      const restored = runRestore(fixture, archive);
      expect(restored.status, restored.stderr).toBe(0);
    });

    it("preserves live encryption staging after SIGKILL and reclaims it once the writer exits", async () => {
      const fixture = backupFixture();
      const bin = join(fixture.root, "paused-age-bin");
      const ready = join(fixture.root, "age-ready.json");
      const script = join(bin, "age.mjs");
      mkdirSync(bin);
      writeFileSync(
        join(bin, "age"),
        `#!/bin/sh\nexec "$TEST_NODE" "$TEST_AGE" "$@"\n`,
        { mode: 0o700 },
      );
      writeFileSync(
        script,
        `
import { writeFileSync } from "node:fs";
const candidate = process.argv[5];
writeFileSync(candidate, "partial");
writeFileSync(process.env.TEST_AGE_READY, JSON.stringify({ candidate, pid: process.pid }));
setTimeout(() => process.exit(1), 15_000);
`,
      );
      const child = spawn(process.execPath, ["deploy/scripts/backup.mjs"], {
        env: backupEnvironment(fixture, {
          TMPDIR: fixture.root,
          PATH: `${bin}:${process.env.PATH ?? ""}`,
          TEST_NODE: process.execPath,
          TEST_AGE: script,
          TEST_AGE_READY: ready,
        }),
        stdio: ["ignore", "ignore", "pipe"],
      });
      const exited = once(child, "exit");
      const closed = once(child, "close");
      let writerPid;
      try {
        const writer = await vi.waitFor(
          () =>
            JSON.parse(readFileSync(ready, "utf8")) as {
              candidate: string;
              pid: number;
            },
          { timeout: 5_000 },
        );
        writerPid = writer.pid;
        child.kill("SIGKILL");
        expect(await exited).toEqual([null, "SIGKILL"]);

        const overlapping = runBackup(fixture);
        expect(overlapping.status, overlapping.stderr).toBe(0);
        expect(readFileSync(writer.candidate, "utf8")).toBe("partial");
        const retained = backupArchive(fixture);
        const bytes = readFileSync(retained);

        process.kill(writerPid, "SIGKILL");
        writerPid = undefined;
        await closed;
        const retry = runBackup(fixture);
        expect(retry.status, retry.stderr).toBe(0);
        expect(existsSync(join(writer.candidate, ".."))).toBe(false);
        expect(readFileSync(retained)).toEqual(bytes);
      } finally {
        if (writerPid !== undefined) process.kill(writerPid, "SIGKILL");
        child.kill("SIGKILL");
        await closed;
      }
    }, 20_000);

    it.runIf(existsSync("/dev/full"))(
      "cleans up a disk-full backup and preserves the last restorable archive",
      () => {
        const fixture = backupFixture();
        const work = join(fixture.root, "work");
        const bin = join(fixture.root, "full-bin");
        mkdirSync(work);
        mkdirSync(bin);
        const created = runBackup(fixture, { TMPDIR: work });
        expect(created.status, created.stderr).toBe(0);
        const retained = backupArchive(fixture);
        const bytes = readFileSync(retained);

        // Use /dev/full to return ENOSPC after writing a partial candidate.
        writeFileSync(
          join(bin, "age"),
          '#!/bin/sh\nprintf partial > "$4" || exit 1\nexec dd if="$5" of=/dev/full bs=64 count=1 status=none\n',
          { mode: 0o700 },
        );
        const result = runBackup(fixture, {
          TMPDIR: work,
          PATH: `${bin}:${process.env.PATH ?? ""}`,
          LC_ALL: "C",
        });
        expect(result.status).toBe(1);
        expect(result.stderr).toMatch(/age failed:.*No space left on device/);
        expect(result.stdout).toBe("");
        expect(readdirSync(work)).toEqual([]);
        expect(readdirSync(fixture.backupDirectory)).toEqual([
          basename(retained),
        ]);
        expect(readFileSync(retained)).toEqual(bytes);

        const restored = runRestore(fixture, retained);
        expect(restored.status, restored.stderr).toBe(0);
        expect(JSON.parse(restored.stdout)).toMatchObject({
          projectSourceCount: 1,
        });
      },
    );

    it.runIf(existsSync("/usr/bin/prlimit") && existsSync("/usr/bin/age"))(
      "does not publish partial output from real age under a child-only file limit",
      () => {
        const fixture = backupFixture();
        const bin = join(fixture.root, "limited-bin");
        mkdirSync(bin);
        writeFileSync(
          join(bin, "age"),
          '#!/bin/sh\nexec /usr/bin/prlimit --fsize=1024:1024 /usr/bin/age "$@"\n',
          { mode: 0o700 },
        );
        const result = runBackup(fixture, {
          PATH: `${bin}:${process.env.PATH ?? ""}`,
        });
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain("age failed");
        expect(readdirSync(fixture.backupDirectory)).toEqual([]);
      },
    );

    it("retains a completed local backup if the optional upload fails", () => {
      const fixture = backupFixture();
      const result = runBackup(fixture, {
        BACKUP_UPLOAD_EXECUTABLE: "/bin/false",
      });
      expect(result.status).not.toBe(0);
      expect(result.stdout).toBe("");
      expect(readdirSync(fixture.backupDirectory)).toHaveLength(1);
      const restored = runRestore(fixture, backupArchive(fixture));
      expect(restored.status, restored.stderr).toBe(0);
    }, 20_000);

    it("includes migrated job-backed Sources alongside current Sources, without duplicating revisions' archives", () => {
      const fixture = backupFixture();
      const legacyId = `source_${"4".repeat(32)}`;
      const key = `jobs/job_${"4".repeat(32)}/input/source.zip`;
      const legacyPath = join(fixture.storageRoot, key);
      mkdirSync(join(legacyPath, ".."), { recursive: true });
      writeFileSync(legacyPath, readFileSync(fixture.sourcePath));
      const database = new RendererDatabase(fixture.databasePath);
      try {
        database.raw
          .prepare(
            `INSERT INTO sources
        (id,owner_user_id,size,sha256,storage_key,status,created_at,updated_at,expires_at,uploaded_at,paths_json)
        SELECT ?,owner_user_id,size,sha256,?,status,created_at,updated_at,expires_at,uploaded_at,paths_json FROM sources WHERE id=?`,
          )
          .run(legacyId, key, fixture.sourceId);
        for (const [index, sourceId, entrypoint] of [
          [0, legacyId, "main.tex"],
          [1, fixture.sourceId, "second.tex"],
        ] as const) {
          database.projects.insertRevision({
            id: `revision_${String(index + 5).repeat(32)}`,
            projectId: fixture.projectId,
            sourceId,
            displayName: `Revision ${index + 2}`,
            originalFilename: entrypoint,
            entrypoint,
            timestamp: new Date().toISOString(),
          });
        }
      } finally {
        database.close();
      }
      const backup = runBackup(fixture);
      expect(backup.status, backup.stderr).toBe(0);
      expect(backupEvents(backup.stdout)[0]).toMatchObject({
        projectSourceCount: 2,
        projectRevisionCount: 3,
      });
      rmSync(fixture.storageRoot, { recursive: true, force: true });
      const restored = runRestore(fixture, backupArchive(fixture));
      expect(restored.status, restored.stderr).toBe(0);
      expect(JSON.parse(restored.stdout)).toMatchObject({
        projectSourceCount: 2,
        projectRevisionCount: 3,
      });
    }, 20_000);

    it.each(["sources", "projects"])(
      "rejects a snapshot with a missing referenced %s row before producing an archive",
      (table) => {
        const fixture = backupFixture();
        const database = new DatabaseSync(fixture.databasePath);
        try {
          database.exec(`PRAGMA foreign_keys=OFF; DELETE FROM ${table}`);
        } finally {
          database.close();
        }
        const backup = runBackup(fixture);
        expect(backup.status).not.toBe(0);
        expect(backup.stderr).toContain("foreign_key_check");
        expect(readdirSync(fixture.backupDirectory)).toEqual([]);
      },
    );

    it("rejects database CHECK corruption before producing an archive", () => {
      const fixture = backupFixture();
      updateDatabase(
        fixture,
        "PRAGMA ignore_check_constraints=ON; UPDATE sources SET size=-1",
      );
      const backup = runBackup(fixture);
      expect(backup.status).not.toBe(0);
      expect(backup.stderr).toContain("integrity_check");
      expect(readdirSync(fixture.backupDirectory)).toEqual([]);
    });

    it.each([1, 2])(
      "rejects foreign key corruption even when a format %i archive has a matching DB digest",
      (format) => {
        const fixture = backupFixture();
        const backup = runBackup(fixture);
        expect(backup.status, backup.stderr).toBe(0);
        const work = decryptBackup(fixture);
        const database = new DatabaseSync(join(work, "renderer.sqlite3"));
        try {
          database.exec("PRAGMA foreign_keys=OFF; DELETE FROM sources");
        } finally {
          database.close();
        }
        const manifest = readManifest(work);
        manifest.format = format;
        manifest.database.size = readFileSync(
          join(work, "renderer.sqlite3"),
        ).length;
        manifest.database.sha256 = createHash("sha256")
          .update(readFileSync(join(work, "renderer.sqlite3")))
          .digest("hex");
        manifest.projectSources.sources = [];
        rmSync(join(work, "project-sources"), { recursive: true });
        writeFileSync(join(work, "manifest.json"), JSON.stringify(manifest));
        const restored = runRestore(fixture, encryptBackup(fixture, work));
        expect(restored.status).not.toBe(0);
        expect(restored.stderr).toContain("foreign_key_check");
      },
    );

    it.each([1, 2])(
      "rejects CHECK corruption in a format %i archive despite a matching DB digest",
      (format) => {
        const fixture = backupFixture();
        expect(runBackup(fixture).status).toBe(0);
        const work = decryptBackup(fixture);
        const database = new DatabaseSync(join(work, "renderer.sqlite3"));
        try {
          database.exec(
            "PRAGMA ignore_check_constraints=ON; UPDATE sources SET size=-1",
          );
        } finally {
          database.close();
        }
        const manifest = readManifest(work);
        manifest.format = format;
        if (format === 1)
          rmSync(join(work, "project-sources"), { recursive: true });
        const bytes = readFileSync(join(work, "renderer.sqlite3"));
        manifest.database = {
          size: bytes.length,
          sha256: createHash("sha256").update(bytes).digest("hex"),
        };
        writeFileSync(join(work, "manifest.json"), JSON.stringify(manifest));
        const restored = runRestore(fixture, encryptBackup(fixture, work));
        expect(restored.status).not.toBe(0);
        expect(restored.stderr).toContain("integrity_check");
      },
    );

    it("validates a private DB without changing its bytes or leaving journals", () => {
      const fixture = backupFixture();
      const bytes = readFileSync(fixture.databasePath);
      const files = readdirSync(fixture.root).sort();
      runCommand(process.execPath, [
        "--input-type=module",
        "-e",
        `
      import { DatabaseSync } from "node:sqlite";
      import { assertBackupDatabase } from "./deploy/scripts/backup-boundary.mjs";
      const database = new DatabaseSync(process.argv[1]);
      try { assertBackupDatabase(database); } finally { database.close(); }
    `,
        fixture.databasePath,
      ]);
      expect(readFileSync(fixture.databasePath)).toEqual(bytes);
      expect(readdirSync(fixture.root).sort()).toEqual(files);
    });

    it("keeps the legacy format-1 database-only restore boundary", () => {
      const fixture = backupFixture();
      expect(runBackup(fixture).status).toBe(0);
      const work = decryptBackup(fixture);
      const manifest = readManifest(work);
      manifest.format = 1;
      Reflect.deleteProperty(manifest, "projectSources");
      writeFileSync(join(work, "manifest.json"), JSON.stringify(manifest));
      rmSync(join(work, "project-sources"), { recursive: true });
      const result = runRestore(fixture, encryptBackup(fixture, work));
      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({
        projectSourceCount: 0,
      });
    });

    it("excludes deleted Projects and generated Job artifacts from the periodic backup", () => {
      const fixture = backupFixture();
      updateDatabase(
        fixture,
        "UPDATE projects SET deleted_at='2026-01-01T00:00:00.000Z'",
      );
      rmSync(fixture.sourcePath);
      mkdirSync(join(fixture.storageRoot, "jobs", "irrelevant", "output"), {
        recursive: true,
      });
      writeFileSync(
        join(fixture.storageRoot, "jobs", "irrelevant", "output", "render.pdf"),
        "excluded generated artifact",
      );
      const backup = runBackup(fixture);
      expect(backup.status, backup.stderr).toBe(0);
      expect(backupEvents(backup.stdout)[0]).toMatchObject({
        projectSourceCount: 0,
        projectRevisionCount: 0,
      });
      const work = decryptBackup(fixture);
      expect(readdirSync(work).sort()).toEqual([
        "manifest.json",
        "renderer.sqlite3",
      ]);
      expect(readManifest(work)).toMatchObject({ artifactsIncluded: false });
      expect(runRestore(fixture, backupArchive(fixture)).status).toBe(0);
    });

    it("restores scrubbed legacy Project history and only the active Source ZIP", () => {
      const fixture = backupFixture({ schemaVersion: 33 });
      const owner = "user_backup_owner";
      const deletedProject = `project_${"4".repeat(32)}`;
      const sharedRevision = `revision_${"5".repeat(32)}`;
      const historicalRevision = `revision_${"6".repeat(32)}`;
      const historicalSource = `source_${"7".repeat(32)}`;
      const orphanSource = `source_${"8".repeat(32)}`;
      const replaySource = `source_${"9".repeat(32)}`;
      const old = "2000-01-01T00:00:00.000Z";
      const future = "2999-01-01T00:00:00.000Z";
      const coordination = join(fixture.root, "coordination");
      const sourceBytes = readFileSync(fixture.sourcePath);
      mkdirSync(coordination);

      const historicalDirectory = join(
        fixture.storageRoot,
        "sources",
        historicalSource,
      );
      mkdirSync(historicalDirectory, { recursive: true });
      const historicalPath = join(historicalDirectory, "source.zip");
      writeFileSync(historicalPath, sourceBytes);
      updateDatabase(
        fixture,
        `
        UPDATE sources SET expires_at='${old}' WHERE id='${fixture.sourceId}';
        INSERT INTO sources
          (id,owner_user_id,size,sha256,storage_key,status,created_at,updated_at,expires_at,deletion_status,deleted_at)
        SELECT '${historicalSource}',owner_user_id,size,sha256,'sources/${historicalSource}/source.zip',
          'ready','${old}','${old}','${old}','retained',NULL
        FROM sources WHERE id='${fixture.sourceId}';
        WITH deleted(id) AS (VALUES ('${orphanSource}'), ('${replaySource}'))
        INSERT INTO sources
          (id,owner_user_id,size,sha256,storage_key,status,created_at,updated_at,expires_at,deletion_status,deleted_at)
        SELECT deleted.id,owner_user_id,size,sha256,'sources/' || deleted.id || '/source.zip',
          'deleted','${old}','${old}','${old}','deleted','${old}'
        FROM deleted CROSS JOIN sources WHERE sources.id='${fixture.sourceId}';
        INSERT INTO idempotency_records
          (actor_type,actor_id,operation,key_hash,request_hash,resource_id,response_code,expires_at,created_at)
        VALUES ('user','${owner}','source.create','key','request','${replaySource}',201,'${future}','${old}');
        INSERT INTO projects(id,owner_user_id,display_name,created_at,updated_at,deleted_at)
        VALUES ('${deletedProject}','${owner}','Legacy','${old}','${old}','${old}');
        INSERT INTO project_revisions(id,project_id,source_id,revision_number,display_name,original_filename,entrypoint,created_at)
        VALUES ('${sharedRevision}','${deletedProject}','${fixture.sourceId}',1,'Original','main.tex','main.tex','${old}'),
               ('${historicalRevision}','${deletedProject}','${historicalSource}',2,'Final','main.tex','main.tex','${old}');
        INSERT INTO project_protected_revisions VALUES ('${deletedProject}','${historicalRevision}');
        INSERT INTO project_document_conditions VALUES
          ('${deletedProject}',1,'[{"kind":"preserve","basis":"user_specified","text":"Referenced condition"}]','${old}'),
          ('${deletedProject}',2,'[{"kind":"preserve","basis":"user_specified","text":"Unused condition"}]','${old}');
        INSERT INTO project_revision_changes VALUES
          ('legacy-change','${deletedProject}','${historicalRevision}','${sharedRevision}',NULL,1,'Private change description','${old}');
        INSERT INTO project_pdf_reviews VALUES
          ('legacy-review','${deletedProject}','${historicalRevision}','historical-job','${"a".repeat(64)}',NULL,1,
           '{"checks":[{"type":"visual","status":"passed","pages":[1],"note":"Private review note"}]}','${old}');
      `,
      );

      const live = new RendererDatabase(fixture.databasePath);
      try {
        live.migrate();
        expect(
          live.raw
            .prepare(
              "SELECT document_content_scrubbed FROM projects WHERE id=?",
            )
            .get(deletedProject),
        ).toEqual({ document_content_scrubbed: 0 });
        expect(live.projects.getOwned(deletedProject, owner)).toBeUndefined();
        expect(live.jobs.storageBreakdownForUser(owner, true).sourceBytes).toBe(
          2 * sourceBytes.length,
        );
        expect(runCleanup(fixture, coordination)).toMatchObject({
          result: "success",
          deletedProjectsScrubbed: 1,
          sourcesDeleted: 1,
          sourceHistoryDeleted: 1,
        });
        expect(live.jobs.storageBreakdownForUser(owner, true).sourceBytes).toBe(
          sourceBytes.length,
        );
        expect(live.jobs.storageUsageForUser(owner)).toBe(sourceBytes.length);
        // Age the file-deletion record past the row-retention cutoff.
        live.raw
          .prepare("UPDATE sources SET deleted_at=? WHERE id=?")
          .run(old, historicalSource);
        expect(runCleanup(fixture, coordination)).toMatchObject({
          result: "success",
          deletedProjectsScrubbed: 0,
          sourceHistoryDeleted: 0,
        });
      } finally {
        live.close();
      }
      expect(existsSync(historicalPath)).toBe(false);
      expect(readFileSync(fixture.sourcePath)).toEqual(sourceBytes);

      const backup = runBackup(fixture, {
        BACKUP_SOURCE_COORDINATION_DIR: coordination,
      });
      expect(backup.status, backup.stderr).toBe(0);
      rmSync(fixture.storageRoot, { recursive: true, force: true });
      const verification = runRestore(fixture, backupArchive(fixture));
      expect(verification.status, verification.stderr).toBe(0);
      expect(JSON.parse(verification.stdout)).toMatchObject({
        event: "restore_test.completed",
        projectSourceCount: 1,
        projectRevisionCount: 1,
      });
      const restored = decryptBackup(fixture);
      expect(readdirSync(join(restored, "project-sources"))).toEqual([
        fixture.sourceId,
      ]);
      expect(
        readFileSync(
          join(restored, "project-sources", fixture.sourceId, "source.zip"),
        ),
      ).toEqual(sourceBytes);
      const snapshot = new RendererDatabase(join(restored, "renderer.sqlite3"));
      try {
        expect(snapshot.raw.prepare("PRAGMA foreign_key_check").all()).toEqual(
          [],
        );
        expect(
          snapshot.raw
            .prepare(
              "SELECT document_content_scrubbed FROM projects WHERE id=?",
            )
            .get(deletedProject),
        ).toEqual({
          document_content_scrubbed: 1,
        });
        expect(
          snapshot.projects.getOwned(deletedProject, owner),
        ).toBeUndefined();
        expect(
          snapshot.projects.revisionOwned(fixture.revisionId, owner)?.source_id,
        ).toBe(fixture.sourceId);
        expect(snapshot.projects.revisions(deletedProject)).toMatchObject([
          { id: historicalRevision, source_id: historicalSource },
          { id: sharedRevision, source_id: fixture.sourceId },
        ]);
        expect(
          snapshot.raw
            .prepare("SELECT * FROM project_protected_revisions")
            .all(),
        ).toEqual([
          { project_id: deletedProject, revision_id: historicalRevision },
        ]);
        expect(
          snapshot.raw
            .prepare(
              "SELECT version, json_extract(conditions_json,'$[0].text') AS text FROM project_document_conditions",
            )
            .all(),
        ).toEqual([{ version: 1, text: "Referenced condition" }]);
        expect(
          snapshot.raw
            .prepare(
              "SELECT description,conditions_version FROM project_revision_changes",
            )
            .get(),
        ).toEqual({
          description: "",
          conditions_version: 1,
        });
        expect(
          snapshot.raw
            .prepare(
              "SELECT conditions_version,review_json FROM project_pdf_reviews",
            )
            .get(),
        ).toEqual({
          conditions_version: 1,
          review_json:
            '{"checks":[{"type":"visual","status":"passed","pages":[1]}]}',
        });
        expect(snapshot.sources.get(historicalSource)?.status).toBe("deleted");
        expect(snapshot.sources.get(orphanSource)).toBeUndefined();
        expect(snapshot.sources.get(replaySource)?.status).toBe("deleted");
        expect(
          snapshot.jobs.storageBreakdownForUser(owner, true).sourceBytes,
        ).toBe(sourceBytes.length);
      } finally {
        snapshot.close();
      }
    });

    it.each(["file", "parent", "legacy-parent", "storage-root"])(
      "rejects a %s symlink instead of reading outside the storage root",
      (kind) => {
        const fixture = backupFixture();
        let target = fixture.sourcePath;
        if (kind === "parent") target = join(fixture.sourcePath, "..");
        if (kind === "storage-root") target = fixture.storageRoot;
        if (kind === "legacy-parent") {
          const key = `jobs/job_${"1".repeat(32)}/input/source.zip`;
          const legacy = join(fixture.storageRoot, key);
          mkdirSync(join(legacy, ".."), { recursive: true });
          renameSync(fixture.sourcePath, legacy);
          updateDatabase(fixture, `UPDATE sources SET storage_key='${key}'`);
          target = join(legacy, "..");
        }
        const outside = join(fixture.root, "outside");
        renameSync(target, outside);
        symlinkSync(outside, target);
        const backup = runBackup(fixture);
        expect(backup.status).not.toBe(0);
        expect(backup.stderr).toContain("Could not back up Project Source");
        expect(readdirSync(fixture.backupDirectory)).toEqual([]);
        expect(existsSync(outside)).toBe(true);
      },
    );

    it.each(["hardlink", "fifo"])(
      "rejects a %s Project Source without hanging or producing an archive",
      (kind) => {
        const fixture = backupFixture();
        if (kind === "hardlink")
          linkSync(fixture.sourcePath, join(fixture.root, "other-link"));
        else {
          rmSync(fixture.sourcePath);
          runCommand("mkfifo", [fixture.sourcePath]);
        }
        const backup = runBackup(fixture);
        expect(backup.status).not.toBe(0);
        expect(backup.stderr).toContain("single-link regular file");
        expect(readdirSync(fixture.backupDirectory)).toEqual([]);
      },
    );

    it.runIf(process.getuid?.() !== 0)(
      "fails closed when a Project Source is unreadable",
      () => {
        const fixture = backupFixture();
        chmodSync(fixture.sourcePath, 0o000);
        const backup = runBackup(fixture);
        expect(backup.status).not.toBe(0);
        expect(backup.stderr).toContain("EACCES");
        expect(readdirSync(fixture.backupDirectory)).toEqual([]);
      },
    );

    it.each([
      "../outside.zip",
      "/etc/passwd",
      `sources/source_${"2".repeat(32)}/source.zip`,
      `jobs/job_${"2".repeat(32)}/input/source.zip`,
      `jobs/job_${"1".repeat(32)}/input/../source.zip`,
    ])("rejects an unsupported Project Source storage key: %s", (key) => {
      const fixture = backupFixture();
      updateDatabase(fixture, `UPDATE sources SET storage_key='${key}'`);
      const backup = runBackup(fixture);
      expect(backup.status).not.toBe(0);
      expect(backup.stderr).toContain("storage key is invalid");
      expect(readdirSync(fixture.backupDirectory)).toEqual([]);
    });

    it("rejects an invalid Source ID without allowing the revision join to hide it", () => {
      const fixture = backupFixture();
      updateDatabase(
        fixture,
        "PRAGMA foreign_keys=OFF; UPDATE sources SET id='../outside'; UPDATE project_revisions SET source_id='../outside'",
      );
      const backup = runBackup(fixture);
      expect(backup.status).not.toBe(0);
      expect(backup.stderr).toContain("metadata is invalid");
    });

    it.each(["size", "checksum", "metadata"])(
      "rejects a Project Source %s mismatch",
      (kind) => {
        const fixture = backupFixture();
        if (kind === "size")
          updateDatabase(fixture, "UPDATE sources SET size=size+1");
        else if (kind === "metadata")
          updateDatabase(
            fixture,
            `UPDATE sources SET sha256='${"z".repeat(64)}'`,
          );
        else
          writeFileSync(
            fixture.sourcePath,
            Buffer.alloc(readFileSync(fixture.sourcePath).length, 42),
          );
        const backup = runBackup(fixture);
        expect(backup.status).not.toBe(0);
        expect(backup.stderr).toMatch(/does not match|metadata is invalid/);
        expect(readdirSync(fixture.backupDirectory)).toEqual([]);
      },
    );

    it.each(["missing-file", "checksum", "source-mapping", "revision-mapping"])(
      "rejects an incomplete or inconsistent restore: %s",
      (kind) => {
        const fixture = backupFixture();
        expect(runBackup(fixture).status).toBe(0);
        const work = decryptBackup(fixture);
        const source = join(
          work,
          "project-sources",
          fixture.sourceId,
          "source.zip",
        );
        if (kind === "missing-file") rmSync(source);
        else if (kind === "checksum")
          writeFileSync(source, Buffer.alloc(readFileSync(source).length, 42));
        else {
          const manifest = readManifest(work);
          if (kind === "source-mapping") manifest.projectSources.sources = [];
          else manifest.projectSources.revisions = [];
          writeFileSync(join(work, "manifest.json"), JSON.stringify(manifest));
        }
        const restored = runRestore(fixture, encryptBackup(fixture, work));
        expect(restored.status).not.toBe(0);
        expect(restored.stderr).not.toContain("restore_test.completed");
      },
    );

    it.each([
      "file-symlink",
      "parent-symlink",
      "hardlink",
      "traversal",
      "absolute",
      "duplicate",
      "unexpected-file",
      "unexpected-directory",
    ])("rejects %s archive entries before extraction", (kind) => {
      const fixture = backupFixture();
      expect(runBackup(fixture).status).toBe(0);
      const work = decryptBackup(fixture);
      const source = join(
        work,
        "project-sources",
        fixture.sourceId,
        "source.zip",
      );
      const outside = join(fixture.root, "outside");
      if (kind === "file-symlink" || kind === "parent-symlink") {
        const original = kind === "file-symlink" ? source : join(source, "..");
        renameSync(original, outside);
        symlinkSync(outside, original);
      } else if (kind === "hardlink") {
        rmSync(source);
        linkSync(join(work, "renderer.sqlite3"), source);
      } else if (kind === "unexpected-file") {
        writeFileSync(join(work, "extra-secret"), "excluded");
      } else if (kind === "unexpected-directory") {
        mkdirSync(
          join(
            work,
            "jobs",
            `job_${"a".repeat(32)}`,
            "outputs",
            "1",
            "svg",
            "objects",
          ),
          { recursive: true },
        );
      }
      const transform =
        kind === "traversal"
          ? ["--transform=s,^manifest.json$,../escaped-backup-manifest.json,"]
          : kind === "absolute"
            ? ["--transform=s,^manifest.json$,/escaped-backup-manifest.json,"]
            : [];
      const restored = runRestore(
        fixture,
        encryptBackup(
          fixture,
          work,
          transform,
          kind === "duplicate" ? ["manifest.json"] : [],
        ),
      );
      expect(restored.status).not.toBe(0);
      expect(restored.stderr).toContain("unsafe or duplicate entry");
      if (kind.includes("symlink")) expect(existsSync(outside)).toBe(true);
    });

    it("publishes and restores a final SVG archive with a listing over 16 MiB", () => {
      const fixture = backupFixture();
      const database = new RendererDatabase(fixture.databasePath);
      const timestamp = new Date().toISOString();
      const projectCount = 660;
      const svgCount = 200;
      try {
        const revision = database.raw.prepare(`INSERT INTO project_revisions
          (id,project_id,source_id,revision_number,display_name,original_filename,entrypoint,created_at)
          VALUES (?,?,?,1,'Revision','main.tex','main.tex',?)`);
        const select = database.raw.prepare(
          "INSERT INTO project_final_versions VALUES (?,?,?)",
        );
        const record = database.raw
          .prepare(`INSERT INTO project_final_version_artifacts
          SELECT ?,relative_path,id,type,size,sha256,storage_generation FROM artifacts WHERE job_id=?`);
        const setRevision = database.raw.prepare(
          "UPDATE projects SET final_selection_revision=? WHERE id=?",
        );
        const setFinal = database.raw.prepare(
          "UPDATE jobs SET was_project_final=1 WHERE id=?",
        );
        const outputs = [
          ["pdf", "result.pdf", ""],
          ["svg_manifest", "svg/manifest.json", "{}"],
          ...Array.from(
            { length: svgCount },
            (_, index) =>
              [
                "svg",
                `svg/objects/math-${String(index + 1).padStart(6, "0")}.svg`,
                "",
              ] as const,
          ),
        ] as const;
        database.transaction(() => {
          for (let index = 0; index < projectCount; index++) {
            const suffix = (index + 16).toString(16).padStart(32, "0");
            const projectId = `project_${suffix}`,
              revisionId = `revision_${suffix}`,
              jobId = `job_${suffix}`;
            database.projects.insert({
              id: projectId,
              ownerUserId: backupActor.userId,
              displayName: "SVG project",
              timestamp,
            });
            revision.run(revisionId, projectId, fixture.sourceId, timestamp);
            addBackupJob(
              { ...fixture, revisionId },
              database,
              outputs,
              undefined,
              jobId,
            );
            select.run(projectId, jobId, timestamp);
            record.run(projectId, jobId);
            setRevision.run(`final_${suffix}`, projectId);
            setFinal.run(jobId);
          }
        });
      } finally {
        database.close();
      }
      const projectFinalArtifactCount = projectCount * (svgCount + 2);
      // Both commands walk the full artifact inventory on the local filesystem.
      const archiveTimeoutMs = 240_000;
      const archiveEnvironment = { TMPDIR: fixture.root };
      // Exercise the actual files, manifest and tar, while avoiding a disk
      // flush for each plaintext SVG in this large inventory fixture.
      const hook = join(fixture.root, "staging-sync.mjs");
      writeFileSync(
        hook,
        `
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
const open = fs.open;
fs.open = async (path, flags, ...args) => {
  const handle = await open(path, flags, ...args);
  if (flags === "wx" && typeof path === "string" &&
      path.startsWith(join(tmpdir(), "latex-renderer-backup-")) && path.includes("/jobs/")) {
    handle.sync = async () => {};
  }
  return handle;
};
syncBuiltinESMExports();
`,
      );
      const created = runBackup(
        fixture,
        {
          ...archiveEnvironment,
          NODE_OPTIONS: `--import=${pathToFileURL(hook).href}`,
        },
        process.cwd(),
        archiveTimeoutMs,
      );
      expect(created.status, created.error?.message ?? created.stderr).toBe(0);
      expect(backupEvents(created.stdout)[0]).toMatchObject({
        projectFinalArtifactCount,
      });
      const tarPath = join(fixture.root, "large-backup.tar");
      runCommand("age", [
        "-d",
        "-i",
        fixture.identity,
        "-o",
        tarPath,
        backupArchive(fixture),
      ]);
      const listing = spawnSync(
        "bash",
        [
          "-o",
          "pipefail",
          "-c",
          'LC_ALL=C tar -tvf "$1" --numeric-owner --full-time --quoting-style=escape | wc -c',
          "tar-listing-size",
          tarPath,
        ],
        { encoding: "utf8", timeout: 15_000 },
      );
      expect(listing.status, listing.stderr).toBe(0);
      expect(Number(listing.stdout)).toBeGreaterThan(16 * 1024 * 1024);
      rmSync(tarPath);
      const restored = runRestore(
        fixture,
        backupArchive(fixture),
        archiveEnvironment,
        archiveTimeoutMs,
      );
      expect(restored.status, restored.error?.message ?? restored.stderr).toBe(
        0,
      );
      expect(JSON.parse(restored.stdout)).toMatchObject({
        projectFinalArtifactCount,
      });
    }, 530_000);

    it("backs up and restore-tests every Source referenced by an active Project revision", () => {
      const fixture = backupFixture();
      const originalDatabase = readFileSync(fixture.databasePath);
      const backup = runBackup(fixture);
      expect(backup.status, backup.stderr).toBe(0);
      expect(readFileSync(fixture.databasePath)).toEqual(originalDatabase);
      const events = backupEvents(backup.stdout);
      expect(events).toHaveLength(2);
      expect(events[0]).toMatchObject({
        event: "backup.completed",
        projectSourceCount: 1,
        projectRevisionCount: 1,
      });
      expect(events[1]).toHaveProperty(
        "event",
        expect.stringMatching(/^backup\.retention(?:_skipped)?$/),
      );
      rmSync(fixture.storageRoot, { recursive: true, force: true });

      const archive = join(
        fixture.backupDirectory,
        readdirSync(fixture.backupDirectory).find((name) =>
          name.endsWith(".age"),
        ) ?? "missing.age",
      );
      const restored = spawnSync(
        process.execPath,
        ["deploy/scripts/restore-test.mjs", archive],
        {
          cwd: process.cwd(),
          encoding: "utf8",
          env: {
            ...process.env,
            BACKUP_AGE_IDENTITY_FILE: fixture.identity,
          },
        },
      );
      expect(restored.status, restored.stderr).toBe(0);
      expect(JSON.parse(restored.stdout)).toMatchObject({
        event: "restore_test.completed",
        projectSourceCount: 1,
        projectRevisionCount: 1,
      });
    }, 20_000);

    it("fails closed when an active Project Source is absent", () => {
      const fixture = backupFixture();
      rmSync(fixture.sourcePath);
      const coordination = join(fixture.root, "coordination");
      mkdirSync(coordination);
      const backup = runBackup(fixture, {
        BACKUP_SOURCE_COORDINATION_DIR: coordination,
        INVOCATION_ID: "a".repeat(32) + "/private",
      });
      expect(readWorkRecords(backupRecords(coordination))).not.toHaveProperty(
        "backupFailure",
      );
      expect(backup.status).not.toBe(0);
      expect(backup.stderr).toContain("Could not back up Project Source");
      expect(readdirSync(fixture.backupDirectory)).toEqual([]);
    });
  },
);

function backupFixture({
  generateAgeKeys = true,
  schemaVersion,
}: {
  generateAgeKeys?: boolean;
  schemaVersion?: number;
} = {}) {
  const root = mkdtempSync(join(tmpdir(), "latex-backup-test-"));
  roots.push(root);
  const databasePath = join(root, "renderer.sqlite3");
  const storageRoot = join(root, "storage");
  const backupDirectory = join(root, "backups");
  const identity = join(root, "age-identity.txt");
  const recipient = join(root, "age-recipient.txt");
  const sourceId = `source_${"1".repeat(32)}`;
  const projectId = `project_${"2".repeat(32)}`;
  const revisionId = `revision_${"3".repeat(32)}`;
  const sourceBytes = Buffer.from("immutable project source archive\n");
  const sourceDigest = createHash("sha256").update(sourceBytes).digest("hex");
  const sourceDirectory = join(storageRoot, "sources", sourceId);
  const sourcePath = join(sourceDirectory, "source.zip");
  mkdirSync(sourceDirectory, { recursive: true });
  mkdirSync(backupDirectory, { recursive: true });
  writeFileSync(sourcePath, sourceBytes, { mode: 0o600 });

  const database = new RendererDatabase(databasePath);
  if (schemaVersion === undefined) database.migrate();
  else applyMigrationsThrough(database, schemaVersion);
  const timestamp = new Date().toISOString();
  database.users.insertInvitation({
    id: "user_backup_owner",
    email: null,
    displayName: "Backup owner",
    role: "user",
    createdBy: "test",
    timestamp,
  });
  database.raw
    .prepare(
      `INSERT INTO sources
       (id,owner_user_id,size,sha256,storage_key,status,created_at,updated_at,expires_at,uploaded_at,paths_json)
       VALUES (?,?,?,?,?,'ready',?,?,?,?,?)`,
    )
    .run(
      sourceId,
      "user_backup_owner",
      sourceBytes.length,
      sourceDigest,
      `sources/${sourceId}/source.zip`,
      timestamp,
      timestamp,
      "2099-01-01T00:00:00.000Z",
      timestamp,
      '["main.tex"]',
    );
  database.projects.insert({
    id: projectId,
    ownerUserId: "user_backup_owner",
    displayName: "Backup project",
    timestamp,
  });
  database.raw
    .prepare(
      `INSERT INTO project_revisions
       (id,project_id,source_id,revision_number,display_name,original_filename,entrypoint,created_at)
       VALUES (?,?,?,1,'Revision 1','main.tex','main.tex',?)`,
    )
    .run(revisionId, projectId, sourceId, timestamp);
  database.close();

  if (generateAgeKeys) {
    const generated = spawnSync("age-keygen", ["-o", identity], {
      encoding: "utf8",
    });
    expect(generated.status, generated.stderr).toBe(0);
    const publicKey = spawnSync("age-keygen", ["-y", identity], {
      encoding: "utf8",
    });
    expect(publicKey.status, publicKey.stderr).toBe(0);
    writeFileSync(recipient, publicKey.stdout, { mode: 0o600 });
  }
  return {
    root,
    databasePath,
    storageRoot,
    backupDirectory,
    identity,
    recipient,
    sourcePath,
    sourceId,
    projectId,
    revisionId,
  };
}

async function finalSvgBackupFixture() {
  const fixture = backupFixture();
  const database = new RendererDatabase(fixture.databasePath);
  const first = "svg/objects/math-000001.svg";
  const second = "svg/objects/math-000002.svg";
  try {
    const jobId = addBackupJob(fixture, database, [
      ["pdf", "result.pdf", "PDF"],
      [
        "svg_manifest",
        "svg/manifest.json",
        JSON.stringify({
          objects: [{ artifact: first }, { artifact: second }],
        }),
      ],
      ["svg", first, "<svg/>"],
      ["svg", second, "<svg/>"],
    ]);
    await new ProjectOperations(database).updateFinalVersion(
      backupActor,
      fixture.projectId,
      {
        expectedSelectionRevision: null,
        target: { revisionId: fixture.revisionId, jobId },
      },
      fixture.storageRoot,
    );
    return { fixture, objectsDirectory: `jobs/${jobId}/outputs/1/svg/objects` };
  } finally {
    database.close();
  }
}

function addBackupJob(
  fixture: Pick<
    ReturnType<typeof backupFixture>,
    "revisionId" | "sourceId" | "storageRoot"
  >,
  database: RendererDatabase,
  files: readonly (readonly [
    type: string,
    relativePath: string,
    content: string,
  ])[],
  key?: ReturnType<ApiKeyService["create"]>,
  jobId = `job_${"b".repeat(32)}`,
): string {
  const principal = database.webPrincipals.ensure(backupActor.userId);
  const timestamp = new Date().toISOString();
  if (key)
    database.apiKeys.insert({
      id: key.id,
      serviceAccountId: principal.service_account_id,
      name: "Download test",
      prefix: key.prefix,
      kind: key.kind,
      secretHash: key.secretHash,
      pepperId: key.pepperId,
      scopes: ["render:read:own"],
      createdAt: timestamp,
      createdBy: "test",
    });
  database.jobs.insertQueued({
    id: jobId,
    userId: backupActor.userId,
    sourceId: fixture.sourceId,
    timestamp,
    entrypoint: "main.tex",
    projectRevisionId: fixture.revisionId,
    rendererVersion: "test",
    reservedOutputBytes: 0,
    outputs: files.some(([type]) => type === "svg_manifest")
      ? ["pdf", "svg"]
      : ["pdf"],
    serviceAccountId: principal.service_account_id,
    apiKeyId: key?.id ?? principal.api_key_id,
  });
  database.transitionJob(jobId, ["queued"], "succeeded", {
    completed_at: timestamp,
  });
  const output = join(fixture.storageRoot, "jobs", jobId, "outputs", "1");
  const directories = new Set<string>();
  const insert = database.raw.prepare(`INSERT INTO artifacts
    (id,job_id,type,storage_generation,relative_path,sha256,size,created_at) VALUES (?,?,?,1,?,?,?,?)`);
  const digests = new Map<string, string>();
  for (const [type, relativePath, content] of files) {
    const path = join(output, relativePath);
    const directory = dirname(path);
    if (!directories.has(directory)) {
      mkdirSync(directory, { recursive: true });
      directories.add(directory);
    }
    writeFileSync(path, content);
    let sha256 = digests.get(content);
    if (!sha256) {
      sha256 = createHash("sha256").update(content).digest("hex");
      digests.set(content, sha256);
    }
    insert.run(
      `artifact_${jobId}_${relativePath}`,
      jobId,
      type,
      relativePath,
      sha256,
      Buffer.byteLength(content),
      timestamp,
    );
  }
  return jobId;
}

/** The files that protect Sources, without the record of the backup state. */
function leaseFiles(coordination: string) {
  return readdirSync(coordination).filter(
    (name) => name !== basename(backupRecords(coordination)),
  );
}

function runBackup(
  fixture: ReturnType<typeof backupFixture>,
  environment: NodeJS.ProcessEnv = {},
  cwd = process.cwd(),
  timeout = 15_000,
  args: string[] = [],
) {
  return spawnSync(
    process.execPath,
    [join(process.cwd(), "deploy/scripts/backup.mjs"), ...args],
    {
      cwd,
      encoding: "utf8",
      timeout,
      env: backupEnvironment(fixture, environment),
    },
  );
}

function runCapacityCheck(
  fixture: ReturnType<typeof backupFixture>,
  capacity: {
    filesystem: string;
    temporaryMiB: number;
    destinationMiB: number;
    retry?: { temporaryMiB: number; destinationMiB: number };
  },
  destination = fixture.backupDirectory,
  environment: NodeJS.ProcessEnv = {},
  reuseMiB?: number,
) {
  const temporaryRoot = join(fixture.root, "tmp");
  const coordination = join(fixture.root, "coordination");
  mkdirSync(temporaryRoot);
  mkdirSync(coordination);
  const hook = join(fixture.root, "capacity.mjs");
  writeFileSync(
    hook,
    `import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
const { stat, mkdtemp, rm } = fs;
const temporaryRoot = ${JSON.stringify(temporaryRoot)};
const destinationProbe = ${JSON.stringify(fixture.backupDirectory)};
const reuseMiB = ${JSON.stringify(reuseMiB ?? null)};
const retry = ${JSON.stringify(capacity.retry ?? null)};
const root = ${JSON.stringify(fixture.root)};
let work;
let discardedBytes = 0n;
async function snapshotSize() {
  if (!work) return 0n;
  try {
    return (await stat(join(work, "renderer.sqlite3"), { bigint: true })).size;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return 0n;
  }
}
fs.stat = async (path, ...options) => {
  const info = await stat(path, ...options);
  if (path === temporaryRoot) info.dev = 1;
  if (path === destinationProbe) info.dev = ${capacity.filesystem === "shared" ? 1 : 2};
  return info;
};
fs.statfs = async (path, options) => {
  if (options.bigint !== true) throw new Error("Expected bigint disk probe");
  // Leave the reserve, journal header and exactly one data block.
  if (work && process.env.GROWTH_SCENARIO === "lost") return { bsize: 4096n, bavail: 512n + 16n + 1n };
  const stagedBlocks = ((await snapshotSize()) + 4095n) / 4096n;
  const space = retry && discardedBytes ? retry : ${JSON.stringify(capacity)};
  if (path === temporaryRoot) return { bsize: 4096n, bavail: BigInt(space.temporaryMiB) * 256n - stagedBlocks };
  if (path === destinationProbe) return { bsize: 4096n, bavail: BigInt(space.destinationMiB) * 256n - (${capacity.filesystem === "shared"} ? stagedBlocks : 0n) };
  throw new Error("Unexpected disk probe: " + path);
};
fs.mkdtemp = async (prefix) => {
  if (work) return mkdtemp(prefix);
  if (reuseMiB === null) throw new Error("Backup reached staging");
  const database = new DatabaseSync(process.env.DATABASE_PATH);
  try {
    const pages = database.prepare("PRAGMA page_count");
    const before = pages.get().page_count;
    database.prepare("INSERT INTO retained_history VALUES (zeroblob(?))").run(reuseMiB * 1024 ** 2);
    if (process.env.GROWTH_SCENARIO === "files") database.exec("UPDATE sources SET size=4*1024*1024");
    if (pages.get().page_count !== before) throw new Error("Writer did not reuse freelist pages");
  } finally {
    database.close();
  }
  work = await mkdtemp(prefix);
  return work;
};
fs.rm = async (path, options) => {
  if (work && path === join(work, "renderer.sqlite3")) {
    discardedBytes = await snapshotSize();
    if (process.env.GROWTH_SCENARIO === "cleanup") throw new Error("Cannot discard snapshot");
  }
  if (path === work && process.env.GROWTH_SCENARIO !== "success") {
    await fs.writeFile(join(root, "snapshot-bytes"), String(discardedBytes || await snapshotSize()));
    const copied = await fs.readdir(work);
    if (copied.includes("project-sources") || copied.some((name) => name.endsWith(".tar")))
      throw new Error("Backup copied archive data before rechecking capacity");
  }
  return rm(path, options);
};
syncBuiltinESMExports();
`,
  );
  const imports = [pathToFileURL(hook)];
  if (capacity.retry)
    imports.push(new URL("./fixtures/backup-growth.mjs", import.meta.url));
  return runBackup(fixture, {
    NODE_OPTIONS: imports.map((url) => `--import=${url.href}`).join(" "),
    TMPDIR: temporaryRoot,
    BACKUP_DIRECTORY: destination,
    BACKUP_SOURCE_COORDINATION_DIR: coordination,
    ...environment,
  });
}

function backupEnvironment(
  fixture: ReturnType<typeof backupFixture>,
  environment: NodeJS.ProcessEnv,
) {
  return {
    ...process.env,
    DATABASE_PATH: fixture.databasePath,
    STORAGE_ROOT: fixture.storageRoot,
    BACKUP_DIRECTORY: fixture.backupDirectory,
    BACKUP_AGE_RECIPIENT_FILE: fixture.recipient,
    BACKUP_UPLOAD_EXECUTABLE: "",
    ...environment,
  };
}

function startPausedBackup(
  fixture: ReturnType<typeof backupFixture>,
  coordination: string,
  killLeaseHolder = false,
) {
  // Pause before the first Source is copied, with the real snapshot lease held.
  const preload = `
    import fs from "node:fs/promises";
    import { spawn } from "node:child_process";
    import { once } from "node:events";
    import { syncBuiltinESMExports } from "node:module";
    import { readMutationIdentity } from ${JSON.stringify(new URL("../deploy/scripts/mutation-lock.mjs", import.meta.url).href)};
    let leaseFd;
    async function killHolder() {
      // flock has already exited. Give a disposable child a reference to
      // the same locked description and prove it holds the lease before killing it.
      const parent = await readMutationIdentity("self", leaseFd);
      if (!parent) throw new Error("Parent does not hold the lease");
      const holder = spawn("/usr/bin/sleep", ["20"], {
        stdio: ["ignore", "ignore", "ignore", leaseFd],
      });
      const stopped = once(holder, "close");
      try {
        const lock = await readMutationIdentity(holder.pid, 3);
        if (!lock || lock.ino !== parent.ino || lock.dev !== parent.dev)
          throw new Error("Child did not inherit the lease");
      } finally {
        holder.kill("SIGKILL");
        const [, signal] = await stopped;
        if (signal !== "SIGKILL") throw new Error("Lease holder survived");
      }
    }
    const open = fs.open;
    fs.open = async (path, flags, mode) => {
      if (typeof path === "string" && path.startsWith("/proc/self/fd/") && path.endsWith("/source.zip")) {
        fs.open = open;
        syncBuiltinESMExports();
        if (${killLeaseHolder}) await killHolder();
        process.send("copying");
        await new Promise(resolve => process.once("message", resolve));
        process.disconnect();
      }
      const handle = await open(path, flags, mode);
      if (typeof path === "string" && path.startsWith(process.env.BACKUP_SOURCE_COORDINATION_DIR + "/.pending-lease-"))
        leaseFd = handle.fd;
      return handle;
    };
    syncBuiltinESMExports();
  `;
  const child = spawn(
    process.execPath,
    [
      "--import",
      `data:text/javascript,${encodeURIComponent(preload)}`,
      "deploy/scripts/backup.mjs",
    ],
    {
      env: backupEnvironment(fixture, {
        TMPDIR: fixture.root,
        BACKUP_SOURCE_COORDINATION_DIR: coordination,
      }),
      stdio: ["ignore", "ignore", "pipe", "ipc"],
      timeout: 20_000,
      killSignal: "SIGKILL",
    },
  );
  let stderr = "";
  child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
  });
  const exited = once(child, "close");
  return {
    async waitUntilCopying() {
      const ready = once(child, "message", {
        signal: AbortSignal.timeout(5_000),
      });
      const result: unknown[] = await Promise.race([ready, exited]);
      expect(result[0], stderr).toBe("copying");
    },
    async finish() {
      child.send("resume");
      expect(await exited, stderr).toEqual([0, null]);
    },
    stop() {
      child.kill("SIGKILL");
      return exited;
    },
  };
}

function runCleanup(
  fixture: ReturnType<typeof backupFixture>,
  coordination: string,
) {
  const result = spawnSync(process.execPath, ["deploy/scripts/cleanup.mjs"], {
    env: {
      ...process.env,
      DATABASE_PATH: fixture.databasePath,
      STORAGE_ROOT: fixture.storageRoot,
      BACKUP_SOURCE_COORDINATION_DIR: coordination,
    },
    encoding: "utf8",
    timeout: 10_000,
  });
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout) as unknown;
}

function backupEvents(stdout: string): unknown[] {
  return stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as unknown);
}

function backupArchive(fixture: ReturnType<typeof backupFixture>) {
  return join(
    fixture.backupDirectory,
    readdirSync(fixture.backupDirectory).find((name) =>
      name.endsWith(".age"),
    ) ?? "missing.age",
  );
}

function runRestore(
  fixture: ReturnType<typeof backupFixture>,
  archive: string,
  environment: NodeJS.ProcessEnv = {},
  timeout = 15_000,
) {
  return spawnSync(
    process.execPath,
    ["deploy/scripts/restore-test.mjs", archive],
    {
      encoding: "utf8",
      timeout,
      env: {
        ...process.env,
        ...environment,
        BACKUP_AGE_IDENTITY_FILE: fixture.identity,
      },
    },
  );
}

function decryptBackup(fixture: ReturnType<typeof backupFixture>) {
  const work = join(fixture.root, "decrypted");
  mkdirSync(work);
  runCommand("age", [
    "-d",
    "-i",
    fixture.identity,
    "-o",
    join(work, "backup.tar"),
    backupArchive(fixture),
  ]);
  runCommand("tar", ["-C", work, "-xf", join(work, "backup.tar")]);
  rmSync(join(work, "backup.tar"));
  return work;
}

function encryptBackup(
  fixture: ReturnType<typeof backupFixture>,
  work: string,
  options: string[] = [],
  extraEntries: string[] = [],
) {
  const tar = join(fixture.root, "changed.tar");
  const archive = join(fixture.root, "changed.tar.age");
  const entries = readdirSync(work);
  runCommand("tar", [
    "-C",
    work,
    ...options,
    "-cf",
    tar,
    ...entries,
    ...extraEntries,
  ]);
  runCommand("age", ["-R", fixture.recipient, "-o", archive, tar]);
  return archive;
}

function runCommand(command: string, args: string[]) {
  const result = spawnSync(command, args, { encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
}

interface BackupManifest {
  format: number;
  database: { size: number; sha256: string };
  projectSources: { sources: unknown[]; revisions: unknown[] };
}

function readManifest(work: string) {
  return JSON.parse(
    readFileSync(join(work, "manifest.json"), "utf8"),
  ) as BackupManifest;
}

function updateDatabase(
  fixture: ReturnType<typeof backupFixture>,
  sql: string,
) {
  const database = new DatabaseSync(fixture.databasePath);
  try {
    database.exec(sql);
  } finally {
    database.close();
  }
}
