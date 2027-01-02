import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  localRecovery,
  withLocalRecovery,
} from "../apps/admin-local/src/recovery.js";
import { ApiKeyService } from "@latex-renderer/auth";
import { RendererDatabase } from "@latex-renderer/database";

const journal = vi.hoisted(() => vi.fn<() => unknown>());
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    lstatSync(...args: Parameters<typeof fs.lstatSync>) {
      if (args[0] === "/var/lib/latex-renderer-update-recovery/operation.json")
        return journal();
      return fs.lstatSync(...args);
    },
  };
});

afterEach(() => {
  journal.mockReset();
  vi.restoreAllMocks();
});
it("shares the local transactions and leaves credentials out of audits", async () => {
  const db = new RendererDatabase(":memory:");
  const subject = "private-owner-subject";
  const issuer = "https://issuer.example";
  try {
    db.migrate();
    const keys = new ApiKeyService(
      db,
      new Map([["v1", Buffer.alloc(32, 1)]]),
      "v1",
    );
    const ops = localRecovery(db, {
      passwordPepper: () => Buffer.alloc(32, 2),
      apiKeys: () => keys,
    });
    const owner = { authMode: "oidc", issuer, subject, displayName: "Owner" };
    const id = await ops.bootstrap(owner);
    await expect(ops.bootstrap(owner)).rejects.toThrow();
    expect(ops.listUsers()).toMatchObject([{ id, status: "active" }]);
    db.raw.prepare("UPDATE users SET status='disabled' WHERE id=?").run(id);
    ops.enableUser(id);
    expect(() => ops.enableUser(id)).toThrow();
    const timestamp = new Date().toISOString();
    db.serviceAccounts.insert({
      id: "sa_test",
      ownerUserId: id,
      name: "Test",
      clientType: "generic",
      timestamp,
    });
    const token = ops.issueKey("sa_test");
    expect(token).toMatch(/^lra_/);
    expect(() => ops.issueKey("missing")).toThrow();
    expect(ops.revokeAll()).toBe(1);
    expect(ops.revokeAll()).toBe(0);
    expect(ops.diagnose().issues).toHaveLength(0);
    expect(() => ops.repair("missing")).toThrow();
    expect(() => ops.retire("missing", "missing")).toThrow();
    expect(() =>
      ops.revokeTicket("bad key", { expiresAt: timestamp, reason: "test" }),
    ).toThrow();
    ops.revokeTicket("v1", {
      expiresAt: "2099-01-01T00:00:00.000Z",
      reason: "test",
    });
    const audits = JSON.stringify(
      db.raw.prepare("SELECT * FROM audit_logs").all(),
    );
    for (const action of [
      "user.created",
      "user.enabled",
      "api_key.created",
      "api_key.revoked_all",
      "ticket_key.revoked",
    ])
      expect(audits).toContain(action);
    expect(audits).not.toContain(subject);
    expect(audits).not.toContain(token);
  } finally {
    db.close();
  }
});
it.skipIf(!process.geteuid)(
  "requires root for the menu and accepts a password in memory only",
  async () => {
    if (!process.geteuid) throw new Error("Linux required");
    const uid = vi.spyOn(process, "geteuid").mockReturnValue(1000);
    const secret = "strong-password-fixture";
    const run = () =>
      withLocalRecovery(
        ":memory:",
        { password: Buffer.alloc(32, 2), pepperId: "v1" },
        secret,
        (ops) =>
          ops.bootstrap({
            authMode: "password",
            loginName: "owner",
            displayName: "Owner",
          }),
      );
    await expect(run()).rejects.toThrow("Root required");
    uid.mockReturnValue(0);
    await expect(run()).resolves.toMatch(/^user_/);
  },
  30000,
);

it("compares ticket key expiry as a time and saves it in UTC", () => {
  vi.useFakeTimers({ now: new Date("2030-01-02T00:00:00.000Z") });
  const db = new RendererDatabase(":memory:");
  try {
    db.migrate();
    const ops = localRecovery(db, {
      passwordPepper: () => Buffer.alloc(32, 2),
      apiKeys: () => {
        throw new Error("No API key needed");
      },
    });
    const revoke = (expiresAt: string) =>
      ops.revokeTicket("v1", { reason: "Rotation", expiresAt });
    for (const [input, saved] of [
      ["2030-01-01T20:00:00-08:00", "2030-01-02T04:00:00.000Z"],
      ["2030-01-02T18:00:00+09:00", "2030-01-02T09:00:00.000Z"],
      ["2030-01-02T10:00:00Z", "2030-01-02T10:00:00.000Z"],
    ] as const) {
      revoke(input);
      expect(
        db.raw.prepare("SELECT expires_at FROM revoked_tickets").all(),
      ).toEqual([{ expires_at: saved }]);
    }
    for (const input of ["2030-01-02T08:00:00+09:00", "2030-01-02T00:00:00Z"])
      expect(() => revoke(input)).toThrow(
        expect.objectContaining({
          code: "INVALID_EXPIRY",
          message: "Expiry must be in the future",
        }),
      );
    for (const input of [
      "2030-01-03T00:00:00",
      "2030-01-03",
      "Jan 3 2030",
      "2030-02-30T00:00:00Z",
      "tomorrow",
    ])
      expect(() => revoke(input)).toThrow(
        expect.objectContaining({
          code: "INVALID_EXPIRY",
          message: expect.stringContaining("UTC offset") as unknown,
        }),
      );
    expect(
      db.raw.prepare("SELECT expires_at FROM revoked_tickets").all(),
    ).toEqual([{ expires_at: "2030-01-02T10:00:00.000Z" }]);
  } finally {
    db.close();
    vi.useRealTimers();
  }
});

function recoveryFixture(change?: string) {
  if (!process.geteuid) throw new Error("Linux required");
  vi.spyOn(process, "geteuid").mockReturnValue(0);
  const directory = mkdtempSync(join(tmpdir(), "local-recovery-"));
  const path = join(directory, "renderer.sqlite3");
  const db = new RendererDatabase(path);
  try {
    db.migrate();
    if (change) db.raw.exec(change);
  } finally {
    db.close();
  }
  const before = readFileSync(path);
  const migrate = vi.spyOn(RendererDatabase.prototype, "migrate");
  return {
    run: (action: Parameters<typeof withLocalRecovery>[3]) =>
      withLocalRecovery(path, { pepperId: "v1" }, undefined, action),
    migrate,
    unchanged() {
      expect(migrate).not.toHaveBeenCalled();
      expect(readdirSync(directory)).toEqual(["renderer.sqlite3"]);
      expect(readFileSync(path).equals(before)).toBe(true);
    },
    close: () => rmSync(directory, { recursive: true }),
  };
}

const firstOwner = {
  authMode: "oidc",
  issuer: "https://id.example",
  subject: "owner-id",
  displayName: "Owner",
};

it
  .skipIf(!process.geteuid)
  .each([
    "DELETE FROM schema_migrations WHERE version=(SELECT MAX(version) FROM schema_migrations)",
    "DELETE FROM schema_migrations WHERE version=2",
    "INSERT INTO schema_migrations SELECT MAX(version)+1, 'future' FROM schema_migrations",
    "DROP TABLE schema_migrations",
    "ALTER TABLE schema_migrations RENAME COLUMN version TO invalid_version",
  ])(
  "refuses incompatible databases without upgrading them (%s)",
  async (change) => {
    const f = recoveryFixture(change);
    try {
      for (const action of ["listUsers", "diagnose", "revokeAll"] as const)
        await expect(f.run((ops) => ops[action]())).rejects.toMatchObject({
          code: "LOCAL_SCHEMA_MISMATCH",
          message: expect.stringContaining("server recovery status") as unknown,
        });
      await expect(
        f.run((ops) => ops.bootstrap(firstOwner)),
      ).rejects.toMatchObject({ code: "LOCAL_SCHEMA_MISMATCH" });
      f.unchanged();
    } finally {
      f.close();
    }
  },
);

it.skipIf(!process.geteuid)(
  "allows only inspection if an update is pending or its journal is unreadable",
  async () => {
    const f = recoveryFixture();
    try {
      journal.mockReturnValue({});
      await expect(f.run((ops) => ops.listUsers())).resolves.toEqual([]);
      await expect(f.run((ops) => ops.diagnose())).resolves.toMatchObject({
        issues: [],
      });
      const pending = {
        code: "LOCAL_UPDATE_PENDING",
        message: expect.stringContaining("server recovery status") as unknown,
      };
      await expect(
        f.run((ops) => ops.bootstrap(firstOwner)),
      ).rejects.toMatchObject(pending);
      await expect(
        f.run((ops) =>
          ops.provisionOwner({
            ...firstOwner,
            ownerId: "user_" + "a".repeat(32),
          }),
        ),
      ).rejects.toMatchObject(pending);
      await expect(
        f.run((ops) => ops.issueKey("missing")),
      ).rejects.toMatchObject(pending);
      await expect(f.run((ops) => ops.repair("missing"))).rejects.toMatchObject(
        pending,
      );
      await expect(
        f.run((ops) => ops.retire("old", "new")),
      ).rejects.toMatchObject(pending);
      await expect(
        f.run((ops) => ops.enableUser("missing")),
      ).rejects.toMatchObject(pending);
      await expect(
        f.run((ops) =>
          ops.revokeTicket("v1", {
            reason: "test",
            expiresAt: "2099-01-01T00:00:00Z",
          }),
        ),
      ).rejects.toMatchObject(pending);
      journal.mockImplementation(() => {
        throw new Error("unreadable");
      });
      await expect(f.run((ops) => ops.revokeAll())).rejects.toMatchObject(
        pending,
      );
      f.unchanged();
      journal.mockReset();
      await expect(f.run((ops) => ops.bootstrap(firstOwner))).resolves.toMatch(
        /^user_/,
      );
      expect(f.migrate).not.toHaveBeenCalled();
    } finally {
      f.close();
    }
  },
);
