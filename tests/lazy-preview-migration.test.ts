import { describe, expect, it } from "vitest";
import { RendererDatabase } from "../packages/database/src/index.js";
import { applyMigrationsThrough } from "./fixtures/database-migrations.js";

describe("migration 22 deployment/application parity", () => {
  it.each(["application", "numbered"])(
    "supports normal startup and quota queries after %s migration",
    (mode) => {
      const db = new RendererDatabase(":memory:");
      try {
        // Startup applies 022 in application mode and all later migrations in both modes.
        applyMigrationsThrough(db, mode === "numbered" ? 22 : 21);
        db.migrate();
        expect(db.jobs.storageUsageForUser("missing")).toBe(0);
        expect(
          db.raw
            .prepare("SELECT reserved_bytes FROM job_preview_requests")
            .all(),
        ).toEqual([]);
        expect(
          db.raw.prepare("SELECT * FROM internal_resource_tombstones").all(),
        ).toEqual([]);
        expect(db.raw.prepare("SELECT * FROM source_trees").all()).toEqual([]);
        expect(db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
        expect(db.raw.prepare("PRAGMA integrity_check").get()).toMatchObject({
          integrity_check: "ok",
        });
      } finally {
        db.close();
      }
    },
  );
});
