import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "vitest";
import { RendererDatabase } from "@latex-renderer/database";
import {
  beginFontRetirementCheck,
  fontRetirementStatus,
} from "../../packages/database/src/font-retirement-deferral.js";
import { packSwitchVerifier } from "../../packages/renderer-core/src/font-pack-evidence.js";
import { packGeneration } from "./font-pack-generation.js";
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
  const pack = packGeneration(db, root);
  const { target } = pack;
  const activate = packActivator(pack, root);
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
    pack,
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

export function packActivator(
  pack: ReturnType<typeof packGeneration>,
  root: string,
) {
  const { updates } = pack;
  let expectedActive: string | null = null;
  async function activate(version: number) {
    const op = pack.start(version);
    await op.stage();
    await updates.switchSelection(
      root,
      {
        id: op.id,
        revision: pack.revision(),
        expectedActive,
        action: "activate",
      },
      fontUpdateWorker(),
      packSwitchVerifier(op.source),
    );
    expectedActive = op.id;
    return op.id;
  }
  return activate;
}
