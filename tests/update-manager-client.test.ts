import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RendererDatabase } from "../packages/database/src/index.js";
import { describe, expect, it } from "vitest";
import {
  recordPolicyEvents,
  updateManagerTransportError,
} from "../apps/admin-api/src/services/update-manager.js";

describe("Update Manager transport diagnostics", () => {
  it.each([
    ["ENOENT", "UPDATE_MANAGER_SOCKET_MISSING", 503],
    ["EACCES", "UPDATE_MANAGER_SOCKET_FORBIDDEN", 503],
    ["ECONNREFUSED", "UPDATE_MANAGER_NOT_LISTENING", 503],
    ["ETIMEDOUT", "UPDATE_MANAGER_TIMEOUT", 504],
    ["ECONNRESET", "UPDATE_MANAGER_CONNECTION_LOST", 503],
    ["UNKNOWN", "UPDATE_MANAGER_UNAVAILABLE", 503],
  ])(
    "maps %s without exposing the underlying path or message",
    (transport, code, status) => {
      const error = updateManagerTransportError({
        code: transport,
        message: "sensitive host path",
        path: "/private/config",
      });
      expect(error.code).toBe(code);
      expect(error.status).toBe(status);
      expect(error.message).not.toContain("sensitive");
      expect(error.message).not.toContain("/private/config");
    },
  );
});

it("imports each system policy change once across repeated readers and restarts", async () => {
  const root = mkdtempSync(join(tmpdir(), "update-policy-audit-"));
  const path = join(root, "audit.sqlite");
  const policyEvents = ["preflight", "restore", "rollback"].map(
    (cause, index) => ({
      cause,
      id: String(index).repeat(32),
      at: new Date(Date.now() - (3 - index) * 60_000).toISOString(),
      oldMode: index === 1 ? "notify" : "automatic",
      newMode: index === 1 ? "automatic" : "notify",
    }),
  );
  const sync = async () => {
    const database = new RendererDatabase(path);
    try {
      database.migrate();
      await Promise.resolve();
      recordPolicyEvents(database, {});
      recordPolicyEvents(database, {
        policyEvents: [...policyEvents, null, ...policyEvents],
      });
    } finally {
      database.close();
    }
  };
  try {
    await Promise.all([sync(), sync()]);
    await sync();
    const database = new RendererDatabase(path);
    try {
      const rows = database.raw
        .prepare("SELECT * FROM audit_logs ORDER BY created_at")
        .all();
      expect(rows).toHaveLength(3);
      for (const [index, { id, at, ...metadata }] of policyEvents.entries()) {
        expect(rows[index]).toMatchObject({
          id: `audit_${id}`,
          actor_type: "system",
          action: "application_update.policy_switched",
          created_at: at,
          metadata_json: JSON.stringify(metadata),
        });
      }
    } finally {
      database.close();
    }
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
