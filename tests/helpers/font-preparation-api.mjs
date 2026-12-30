import process from "node:process";
import { Buffer } from "node:buffer";
import { deserialize } from "node:v8";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { sha256Hex } from "@latex-renderer/shared";
import { RendererDatabase } from "@latex-renderer/database";
import { startPreparationApi } from "@latex-renderer/database/font-handoff";
import { prepareDurableFonts } from "../../packages/renderer-core/dist/durable-font-preparation.js";

// A disposable issuer. Dispatch uses the real SQLite request and reply.
// Only the direct path simulates transport. The store continuation stays here.
const {
  storageRoot,
  grant,
  approval,
  state,
  reviews,
  files,
  blobs,
  crash,
  viaDispatch,
  registration,
} = deserialize(Buffer.from(process.argv[2], "base64"));
const db = new RendererDatabase(join(storageRoot, "renderer.db"));
if (viaDispatch)
  grant.credential = { type: "user", sessionHash: sha256Hex("alice session") };
const check = startPreparationApi(db, storageRoot, grant.apiId);
if (crash) {
  db.raw.function("interrupt_commit", () => {
    process.kill(process.pid, "SIGKILL");
    return 0;
  });
  db.raw
    .exec(`CREATE TEMP TRIGGER interrupt AFTER INSERT ON ${registration ? "font_preparation_commits" : "completions"}
    BEGIN SELECT interrupt_commit(); END`);
}
async function waitForLease(stop) {
  const key = sha256Hex(approval.preparationId);
  while (true) {
    stop.throwIfAborted();
    if (
      db.raw
        .prepare(
          "SELECT 1 FROM font_preparation_dispatches WHERE preparation_hash=? AND api_id=? AND lease_id IS NOT NULL",
        )
        .get(key, grant.apiId)
    )
      return;
    await delay(10);
  }
}

async function waitForDirectResult(stop) {
  while (true) {
    stop.throwIfAborted();
    const reply = db.raw.prepare("SELECT result FROM fixture_reply").get();
    if (reply) return reply.result;
    await delay(10);
  }
}

state.reviewed = (pin) =>
  reviews.find(({ entry }) => entry.source.itemId === pin.itemId);
const preview = await prepareDurableFonts(
  approval.preparationId,
  {
    db,
    storageRoot,
    maxUserStorageBytes: 1024 ** 2,
    current: () => state,
    inspect: async () => ({ files, blobs }),
    loadCheck: {
      current: () => approval,
      async check(batch, signal, recheck) {
        if (registration) {
          const binding = { ...registration.binding, apiEpoch: check.epoch };
          await check.registerOffline(
            () => binding,
            batch,
            signal,
            recheck,
            () => grant,
            waitForLease,
          );
          if (registration.loseReply) process.kill(process.pid, "SIGKILL");
          return;
        }
        return viaDispatch
          ? check.dispatch(batch, signal, recheck, () => grant, waitForLease)
          : check(
              batch,
              signal,
              recheck,
              () => grant,
              async (request, stop) => {
                db.raw
                  .prepare("INSERT INTO fixture_request VALUES (?)")
                  .run(JSON.stringify(request));
                return waitForDirectResult(stop);
              },
            );
      },
    },
  },
  new globalThis.AbortController().signal,
);
if (typeof preview === "string") throw new Error("Preview failed");
const outcome = await preview.confirm(approval.actor, approval.planDigest);
if (viaDispatch && outcome === "failed") process.exitCode = 2;
else if (outcome !== "attempted") throw new Error("Preparation failed");
db.close();
