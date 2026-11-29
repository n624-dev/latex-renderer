import { readdirSync, readFileSync } from "node:fs";
import type { RendererDatabase } from "@latex-renderer/database";

export function applyMigrationsThrough(db: RendererDatabase, version: number) {
  const migrations = new URL("../../deploy/migrations/", import.meta.url);
  for (const name of readdirSync(migrations)
    .filter((name) => /^\d{3}_.*\.sql$/.test(name))
    .sort()) {
    if (Number(name.slice(0, 3)) > version) break;
    db.raw.exec(readFileSync(new URL(name, migrations), "utf8"));
  }
}
