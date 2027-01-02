import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RendererDatabase } from "@latex-renderer/database";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  auditSetupChange,
  auditSetupRecovery,
  recordSetupAudit,
  setupChangeAudit,
  writeSetupAudit,
  type SetupAuditEntry,
} from "../deploy/scripts/server-setup-audit.mjs";
import {
  initialServerSetupDefaults,
  patchServerSetupReview,
} from "../packages/server-setup-core/src/index.mjs";

const current = patchServerSetupReview(
  initialServerSetupDefaults(),
  { publicOrigin: "https://renderer.example.test" },
  "initial",
);
const candidate = patchServerSetupReview(
  current,
  { "runtime.maxQueueLength": 71 },
  "existing",
);
const change = {
  scope: "existing" as const,
  candidate,
  reviewed: { current, overrides: {}, unchanged: false },
  reason: "More users",
};
const queue = { name: "runtime.maxQueueLength", after: 71 };

describe("audit of host setting changes", () => {
  let root: string;
  let path: string;
  let db: RendererDatabase;
  const record = vi.fn((entry: SetupAuditEntry) => {
    writeSetupAudit(path, entry);
    return Promise.resolve("recorded" as const);
  });
  const rows = () =>
    db.auditLogs
      .search({ action: "server.settings", page: 1, pageSize: 50 })
      .items.map((row) => ({
        ...row,
        metadata: JSON.parse(row.metadata_json) as Record<string, unknown>,
      }));

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.stubEnv("SUDO_UID", "1000");
    root = await mkdtemp(join(tmpdir(), "setup-audit-"));
    path = join(root, "renderer.sqlite3");
    db = new RendererDatabase(path);
    db.migrate();
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    db.close();
    await rm(root, { recursive: true, force: true });
  });

  it("records the actor, reason, difference and result of an applied change", async () => {
    await expect(
      auditSetupChange(
        change,
        () => Promise.resolve({ installed: true }),
        record,
      ),
    ).resolves.toEqual({ installed: true, audit: "recorded" });
    const [row] = rows();
    expect(row).toMatchObject({
      actor_type: "local",
      actor_id: "server-setup",
      action: "server.settings.applied",
      result: "success",
      metadata: {
        scope: "existing",
        reason: "More users",
        invokedByUid: 1000,
        credentialChanges: [],
      },
    });
    expect(row?.metadata.changes).toEqual([
      expect.objectContaining(queue) as unknown,
    ]);
  });

  it("records a failed change with its code and keeps the original error", async () => {
    const failure = Object.assign(new Error("private detail"), {
      code: "OWNER_NOT_READY",
    });
    await expect(
      auditSetupChange(change, () => Promise.reject(failure), record),
    ).rejects.toBe(failure);
    const [row] = rows();
    expect(row).toMatchObject({
      result: "failure",
      metadata: { errorCode: "OWNER_NOT_READY" },
    });
    expect(row?.metadata_json).not.toContain("private detail");
  });

  it("keeps both operation outcomes when the audit write fails", async () => {
    const missing = () => Promise.resolve("failed" as const);
    await expect(
      auditSetupChange(
        change,
        () => Promise.resolve({ installed: true }),
        missing,
      ),
    ).resolves.toEqual({ installed: true, audit: "failed" });
    const failure = Object.assign(new Error("private"), {
      code: "OPERATION_FAILED",
    });
    await expect(
      auditSetupChange(change, () => Promise.reject(failure), missing),
    ).rejects.toBe(failure);
    expect(failure).toMatchObject({
      code: "OPERATION_FAILED",
      audit: "failed",
    });
  });

  it("writes nothing for unchanged, stale or conflicting setup", async () => {
    const reviewed = { ...change.reviewed, unchanged: true };
    await expect(
      auditSetupChange(
        { ...change, reviewed },
        () => Promise.resolve({ unchanged: true }),
        record,
      ),
    ).resolves.toEqual({ unchanged: true });
    for (const code of [
      "STALE_APPROVAL",
      "SETTINGS_CHANGED",
      "RECOVERY_REQUIRED",
    ]) {
      const rejected = Object.assign(new Error(), { code });
      await expect(
        auditSetupChange(change, () => Promise.reject(rejected), record),
      ).rejects.toBe(rejected);
    }
    expect(record).not.toHaveBeenCalled();
  });

  it("records a recovery only if one took place", async () => {
    await expect(
      auditSetupRecovery(
        "ingress",
        () => Promise.resolve({ recovered: false }),
        {
          record,
        },
      ),
    ).resolves.toEqual({ recovered: false });
    await auditSetupRecovery(
      "existing",
      () => Promise.resolve({ recovered: true }),
      { record },
    );
    await auditSetupRecovery(
      "existing",
      () => Promise.resolve({ recovered: true }),
      { committed: true, record },
    );
    expect(
      rows()
        .map(({ action, metadata }) => [action, metadata.outcome])
        .sort(),
    ).toEqual([
      ["server.settings.recovered", "applied"],
      ["server.settings.recovered", "restored"],
    ]);
  });

  it("runs as the application user and reports a failed write", async () => {
    const run = vi.fn(() => Promise.resolve(""));
    const entry = setupChangeAudit(change);
    await expect(recordSetupAudit(entry, run)).resolves.toBe("recorded");
    expect(run).toHaveBeenCalledWith(
      "/usr/sbin/runuser",
      expect.arrayContaining(["-u", "latex-renderer"]) as unknown,
      JSON.stringify(entry),
      { timeoutMs: 10_000 },
    );
    await expect(
      recordSetupAudit(entry, () => Promise.reject(new Error("locked"))),
    ).resolves.toBe("failed");
  });

  it("keeps the names if the values of a change are too large", () => {
    const reviewed = {
      current,
      unchanged: false,
      credentialChanges: ["certificate"],
    };
    const reason = "x".repeat(24 * 1024);
    const entry = setupChangeAudit({
      ...change,
      reviewed,
      reason,
    });
    expect(entry.metadata).toMatchObject({
      changes: [{ name: "runtime.maxQueueLength" }],
      credentialChanges: ["certificate"],
    });
  });
});
