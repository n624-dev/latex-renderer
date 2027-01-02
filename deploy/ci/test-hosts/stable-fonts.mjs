// Run by the application account in the installed candidate, with local
// test fonts only. The actual Worker must inspect and load each generation.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { parseEnv } from "node:util";

assert.equal(process.argv[2], "stable-host");
const { FontUpdates, RendererDatabase } =
  await import("./packages/database/dist/index.js");
const { fontPeerUid, planFetchedFont } =
  await import("./packages/database/dist/font-handoff.js");
const { RendererFontStore } =
  await import("./packages/renderer-core/dist/font-store.js");
const { dispatchFetchedFont, withFamilyWorker } =
  await import("./packages/renderer-core/dist/font-family-dispatch.js");
const userId = process.argv[1];
const fixtures = JSON.parse(readFileSync(0, "utf8"));
const workerUid = fontPeerUid("api");
assert(workerUid > 0);
process.umask(0o007);
const settings = parseEnv(
  await readFile("/etc/latex-renderer/renderer.env", "utf8"),
);
const storageRoot = "/var/lib/latex-renderer/storage";
const minFreeStorageBytes = Number(settings.MIN_FREE_STORAGE_BYTES);
const database = new RendererDatabase(
  "/var/lib/latex-renderer/renderer.sqlite3",
);
try {
  const store = new RendererFontStore(
    database,
    storageRoot,
    Number(settings.MAX_USER_STORAGE_BYTES),
    minFreeStorageBytes,
  );
  const updates = new FontUpdates(database.raw);
  const source = "debian-main";
  const itemId = "ci-collection";
  const authorize = () => {
    const actor = database.users.get(userId);
    assert(actor?.status === "active" && actor.role === "owner");
  };
  const dispatch = {
    database,
    storageRoot,
    userId,
    workerUid,
    minFreeStorageBytes,
    authorize,
  };
  authorize();
  const target = updates.create(userId, source, itemId);
  updates.configure(target, 0, {
    enabled: true,
    normal: false,
    security: false,
    pin: null,
  });
  const revision = () => updates.target(target).revision;
  let expectedActive = null;
  // The two protected generations deliberately share a different blob.
  for (const [index, filename] of [
    "Axis.ttf",
    "Features.otf",
    "Features.otf",
  ].entries()) {
    const bytes = Buffer.from(fixtures[filename], "base64");
    const original = {
      size: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    };
    const signal = globalThis.AbortSignal.timeout(180000);
    const file = { filename, original };
    const response = await dispatchFetchedFont(dispatch, file, bytes, signal);
    const { inspection } = planFetchedFont(file).verify(bytes, response)
      .files[0];
    assert.equal(inspection.output.sha256, original.sha256);
    const version = String(index + 1);
    const pin = { source, itemId, version, artifact: original };
    const id = "updop_ci_" + version;
    updates.start(target, revision(), {
      id,
      type: "apply",
      priority: "normal",
      pin,
    });
    await store.stageUpdate(
      userId,
      id,
      [{ source: pin, inspection, version, license: null }],
      (hash) => {
        assert.equal(hash, original.sha256);
        return Buffer.from(bytes);
      },
      signal,
      () => {
        authorize();
        return true;
      },
    );
    await withFamilyWorker(
      dispatch,
      [{ filename, bytes, faces: inspection.faces }],
      signal,
      (worker) =>
        updates.switchSelection(
          storageRoot,
          { id, revision: revision(), expectedActive, action: "activate" },
          worker,
          undefined,
          signal,
        ),
    );
    expectedActive = id;
  }
} finally {
  database.close();
}
