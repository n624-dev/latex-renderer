import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "vitest";
import { RendererDatabase } from "@latex-renderer/database";
import {
  beginFontRetirementCheck,
  fontRetirementStatus,
} from "../../packages/database/src/font-retirement-deferral.js";
import { fontGeneration } from "./font-generation.js";
import { fontUpdateWorker } from "../helpers/font-evidence.js";

export async function deferralFixture() {
  const root = mkdtempSync(join(tmpdir(), "font-deferral-"));
  const path = join(root, "db");
  const db = new RendererDatabase(path);
  onTestFinished(() => {
    if (db.raw.isOpen) db.close();
    rmSync(root, { recursive: true, force: true });
  });
  db.migrate();
  writeFileSync(join(root, "snapshot.lock"), "");
  for (const id of ["alice", "bob"])
    db.users.insertInvitation({
      id,
      displayName: id,
      role: "admin",
      createdBy: "test",
      timestamp: "date",
    });
  const provider = fontGeneration(db, root);
  const { target } = provider;
  const activate = generationActivator(provider, root);
  const first = await activate(1);
  const second = await activate(2);
  const active = await activate(3);
  const begin = (id = first, connection = db) =>
    beginFontRetirementCheck(connection, "alice", target, id);
  const status = (connection = db) =>
    fontRetirementStatus(connection, "alice", target);
  const slot = `font_retirement_deferral:${target}`;
  return {
    db,
    path,
    root,
    provider,
    target,
    first,
    second,
    active,
    activate,
    begin,
    status,
    slot,
  };
}

export function generationActivator(
  provider: ReturnType<typeof fontGeneration>,
  root: string,
) {
  const { updates } = provider;
  let expectedActive: string | null = null;
  async function activate(version: number) {
    const op = provider.start(version);
    await op.stage();
    await updates.switchSelection(
      root,
      {
        id: op.id,
        revision: provider.revision(),
        expectedActive,
        action: "activate",
      },
      fontUpdateWorker(),
    );
    expectedActive = op.id;
    return op.id;
  }
  return activate;
}
