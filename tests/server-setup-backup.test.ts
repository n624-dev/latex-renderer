import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RendererDatabase } from "@latex-renderer/database";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleBackupRequest } from "../deploy/scripts/backup-control.mjs";
import { readBackupRetentionPolicy } from "../deploy/scripts/backup-retention.mjs";
import {
  reviewSetupBackupRetention,
  writeInitialBackupRetention,
} from "../deploy/scripts/server-setup-backup.mjs";
import { runSetupBackupCui } from "../deploy/scripts/server-setup-cui.mjs";
import { runServerConfigCommand } from "../deploy/scripts/server-config-cli.mjs";
import { Readable } from "node:stream";

const policy = { maxAgeDays: 5, maxGenerations: 1, maxTotalBytes: 0 };
const older = "latex-renderer-2026-11-26T02-00-00.000Z.tar.age";
const newest = "latex-renderer-2026-11-29T02-00-00.000Z.tar.age";

describe("first-install retention with a real SQLite database and archive inventory", () => {
  let root: string;
  let path: string;
  let db: RendererDatabase;
  const create = vi.fn(() => undefined);
  const prune = vi.fn(() => ({ status: "succeeded", warnings: [] }));
  const retention: Parameters<typeof runSetupBackupCui>[0] = (request) =>
    reviewSetupBackupRetention(request, {
      async control(action, proposedPolicy) {
        if (action === "create") return create();
        if (action === "prune") return prune();
        if (action === "status")
          return { backup: { active: "inactive", result: "success" } };
        const request = { minFreeStorageBytes: 100, proposedPolicy };
        return handleBackupRequest(`retention ${JSON.stringify(request)}\n`, {
          databasePath: path,
          directory: root,
          receiptPath: join(root, "receipt.json"),
          statfs: () => Promise.resolve({ bavail: 60n, bsize: 10n }),
          backupSchedule: () => Promise.resolve("weekly"),
          now: new Date("2026-11-30T02:00:00Z"),
        });
      },
      save(policy, token) {
        writeInitialBackupRetention(path, policy, token);
        return Promise.resolve();
      },
    });

  beforeEach(async () => {
    vi.clearAllMocks();
    // The archive names carry fixed dates; keep the age check relative to them.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-29T03:00:00.000Z"));
    root = await mkdtemp(join(tmpdir(), "setup-backup-"));
    path = join(root, "renderer.sqlite3");
    db = new RendererDatabase(path);
    db.migrate();
  });
  afterEach(async () => {
    vi.useRealTimers();
    db.close();
    await rm(root, { recursive: true, force: true });
  });

  it("needs an archive and a fresh confirmation before writing or pruning", async () => {
    expect(await retention({})).toMatchObject({
      status: "awaiting-backup",
      candidates: null,
    });
    expect(create).not.toHaveBeenCalled();
    await retention({ create: true });
    expect(create).toHaveBeenCalledOnce();
    await writeFile(join(root, older), Buffer.alloc(60));
    const first = await retention({ policy });
    expect(first).toMatchObject({
      status: "review",
      firstBackup: { name: older, bytes: 60 },
      candidates: { maxAgeDays: 14, maxGenerations: 2, maxTotalBytes: 140 },
      proposedPlan: { delete: [], warnings: ["PROTECTED_OVER_BYTES"] },
    });
    if (first.status !== "review" || !first.previewToken)
      throw new Error("Expected preview");
    await writeFile(join(root, newest), Buffer.alloc(70));
    await expect(
      retention({ policy, confirmation: first.previewToken }),
    ).rejects.toMatchObject({
      code: "RETENTION_CONFIRMATION_REQUIRED",
    });
    expect(readBackupRetentionPolicy(db.raw).policy).toBeNull();
    expect(prune).not.toHaveBeenCalled();

    const current = await retention({ policy });
    if (current.status !== "review" || !current.previewToken)
      throw new Error("Expected preview");
    expect(current.proposedPlan).toMatchObject({
      delete: [older],
      protected: [newest],
    });
    const confirm = { policy, confirmation: current.previewToken };
    expect(await retention(confirm)).toMatchObject({ status: "confirmed" });
    expect(readBackupRetentionPolicy(db.raw).policy).toMatchObject(
      confirm.policy,
    );
    expect(
      db.raw.prepare("SELECT actor_type, action FROM audit_logs").all(),
    ).toEqual([{ actor_type: "local", action: "backup.retention.confirmed" }]);
    await expect(retention(confirm)).rejects.toMatchObject({
      code: "RETENTION_ALREADY_CONFIGURED",
    });
    expect(() =>
      writeInitialBackupRetention(
        path,
        { ...policy, maxAgeDays: 20 },
        confirm.confirmation,
      ),
    ).toThrow("RETENTION_ALREADY_CONFIGURED");
    expect(readBackupRetentionPolicy(db.raw).policy).toMatchObject(policy);
    expect(prune).toHaveBeenCalledOnce();
  });

  it("allows CUI deferral even after showing the deletion plan", async () => {
    await writeFile(join(root, newest), Buffer.alloc(60));
    const print = vi.fn();
    const ask = vi.fn(() => Promise.resolve(""));
    await runSetupBackupCui(retention, { ask, print });
    expect(ask).toHaveBeenCalledTimes(4);
    expect(readBackupRetentionPolicy(db.raw).policy).toBeNull();
    ask
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce("PRUNE");
    await runSetupBackupCui(retention, { ask, print });
    expect(readBackupRetentionPolicy(db.raw).policy).not.toBeNull();
    expect(prune).toHaveBeenCalledOnce();
  });
});

it("uses the same review and explicit confirmation through the non-TTY CLI", async () => {
  const installed = vi.fn(() => ({
    setupBackupRetention: vi.fn(() => Promise.resolve({ status: "review" })),
  }));
  const api = installed();
  const run = async (args: string[]) =>
    runServerConfigCommand(
      ["config", "backup-retention", ...args],
      {
        authorized: true,
        invokingUid: 1000,
        machineIdentity: () => "machine",
        state: () => ({ configured: true, hasDb: true, release: "./release" }),
        installed: () => api,
      },
      { input: Readable.from([]), output: vi.fn() },
    );
  expect(await run(["--max-age-days", "5"])).toBe(2);
  expect(api.setupBackupRetention).not.toHaveBeenCalled();
  const flags = [
    "--max-age-days",
    "5",
    "--max-generations",
    "1",
    "--max-total-bytes",
    "0",
  ];
  expect(await run(flags)).toBe(0);
  expect(await run([...flags, "--confirm", "a".repeat(64)])).toBe(0);
  expect(api.setupBackupRetention.mock.calls).toEqual([
    [{ policy }],
    [{ policy, confirmation: "a".repeat(64) }],
  ]);
});
