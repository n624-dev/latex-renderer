/* global runFixtureUpdate */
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
const probe = process.argv[3] === "inspect";
assert(probe || process.argv[3] === "register");
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const blob = (bytes) => ({ size: bytes.length, sha256: sha(bytes) });
const database = new RendererDatabase(
  "/var/lib/latex-renderer/renderer.sqlite3",
  { readonly: probe },
);
try {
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
  if (probe) {
    // No update target, staging or activation is possible in either attempt.
    const filename = "Axis.ttf";
    const bytes = Buffer.from(fixtures[filename], "base64");
    const file = { filename, original: blob(bytes) };
    const evidence = { worker: workerUid, original: file.original.sha256 };
    let response;
    try {
      response = await dispatchFetchedFont(
        dispatch,
        file,
        bytes,
        globalThis.AbortSignal.timeout(180000),
      );
    } catch (error) {
      if (error.status !== 503 || error.code !== "FONT_UNAVAILABLE")
        throw error;
      console.log(
        JSON.stringify({ ...evidence, status: 503, error: error.code }),
      );
    }
    if (response) {
      const { inspection } = planFetchedFont(file).verify(bytes, response)
        .files[0];
      assert.equal(inspection.output.sha256, evidence.original);
      console.log(
        JSON.stringify({
          ...evidence,
          status: 200,
          output: inspection.output.sha256,
        }),
      );
    }
  } else {
    const store = new RendererFontStore(
      database,
      storageRoot,
      Number(settings.MAX_USER_STORAGE_BYTES),
      minFreeStorageBytes,
    );
    const updates = new FontUpdates(database.raw);
    const source = "debian-main";
    const itemId = "ci-collection";
    const target = updates.create(userId, source, itemId);
    updates.configure(target, 0, {
      enabled: true,
      normal: false,
      security: false,
      pin: null,
    });
    const revision = () => updates.target(target).revision;
    let expectedActive = null;
    let loaded = 0;
    // The two protected generations deliberately share a different blob.
    for (const [index, filename] of [
      "Axis.ttf",
      "Features.otf",
      "Features.otf",
    ].entries()) {
      const bytes = Buffer.from(fixtures[filename], "base64");
      const original = blob(bytes);
      const signal = globalThis.AbortSignal.timeout(180000);
      const file = { filename, original };
      console.error(
        "stable-font dispatch",
        index,
        filename,
        original.sha256,
        workerUid,
      );
      const response = await dispatchFetchedFont(dispatch, file, bytes, signal);
      const { inspection } = planFetchedFont(file).verify(bytes, response)
        .files[0];
      assert.equal(inspection.output.sha256, original.sha256);
      console.error("stable-font verified", index, inspection.output.sha256);
      const version = String(index + 1);
      const pin = { source, itemId, version, artifact: original };
      const id = "updop_ci_" + version;
      await runFixtureUpdate(
        database,
        updates,
        target,
        revision(),
        {
          id,
          type: "apply",
          priority: "normal",
          pin,
        },
        async () => {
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
          console.error("stable-font load", index);
          await withFamilyWorker(
            dispatch,
            [{ filename, bytes, faces: inspection.faces }],
            signal,
            (worker) =>
              updates.switchSelection(
                storageRoot,
                {
                  id,
                  revision: revision(),
                  expectedActive,
                  action: "activate",
                },
                worker,
                undefined,
                signal,
              ),
          );
        },
      );
      loaded++;
      expectedActive = id;
      console.error("stable-font activated", index);
    }
    const { zipStoredFiles } =
      await import("./packages/shared/dist/zip-writer.js");
    const axis = Buffer.from(fixtures["Axis.ttf"], "base64");
    const member = "fonts/Axis.ttf";
    const zip = Buffer.from(zipStoredFiles([{ name: member, bytes: axis }]));
    const archive = { filename: "Fonts.zip", original: blob(zip) };
    console.error("stable-font archive", archive.original.sha256);
    const reply = await dispatchFetchedFont(
      dispatch,
      archive,
      zip,
      globalThis.AbortSignal.timeout(180000),
    );
    const result = planFetchedFont(archive).verify(zip, reply);
    assert.equal(result.files.length, 1);
    assert.equal(result.files[0].member, member);
    const extracted = result.files[0].inspection.output.sha256;
    assert.equal(extracted, sha(axis));

    const { encodeServerIcon, dispatchServerIcon } =
      await import("./packages/renderer-core/dist/server-icon.js");
    const pixels = Buffer.alloc(3 * (32 ** 2 + 180 ** 2));
    const png = Buffer.from(encodeServerIcon(pixels).icon, "base64");
    console.error("stable-font icon", sha(png));
    const icons = await dispatchServerIcon(
      storageRoot,
      userId,
      workerUid,
      minFreeStorageBytes,
      png,
      globalThis.AbortSignal.timeout(60000),
    );
    // A solid black image acquires a white inset on both output sizes.
    let offset = 0;
    for (const [size, edge] of [
      [32, 1],
      [180, 6],
    ]) {
      for (let y = 0; y < size; y++)
        for (let x = 0; x < size; x++) {
          const distance = Math.min(x, y, size - x - 1, size - y - 1);
          if (distance >= edge && distance < edge * 2)
            pixels.fill(255, offset, offset + 3);
          offset += 3;
        }
    }
    assert.deepEqual(icons, encodeServerIcon(pixels));
    console.log(
      JSON.stringify({
        loaded,
        archive: archive.original.sha256,
        extracted,
        icon: sha(Buffer.from(icons.icon, "base64")),
        touch: sha(Buffer.from(icons.touch, "base64")),
      }),
    );
  }
} finally {
  database.close();
}
