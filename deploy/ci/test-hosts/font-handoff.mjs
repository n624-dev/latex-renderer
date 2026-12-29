import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { RendererDatabase } from "@latex-renderer/database";
import { sha256Hex } from "@latex-renderer/shared";
import { prepareApplicationDatabase } from "../../scripts/application-database-file.mjs";
import { RendererFontStore } from "../../../packages/renderer-core/dist/font-store.js";
import {
  nextFontRequest,
  processFontRequest,
} from "../../../apps/renderer-worker/dist/font-intake.js";

const [role, api, worker, group] = process.argv.slice(2);
const apiUid = Number(api),
  workerUid = Number(worker),
  gid = Number(group);
assert(apiUid > 0 && workerUid > 0 && apiUid !== workerUid && gid > 0);
assert.equal(process.getegid(), gid);
assert.equal(process.cwd(), "/opt/font-test");
process.umask(0o007);
const storageRoot = "/var/lib/font-test/data/storage";
const databasePath = resolve(storageRoot, "../test.sqlite3");

if (role === "api") {
  assert.equal(process.geteuid(), apiUid);
  assert.equal(process.env.DOCKER_HOST, undefined);
  await prepareApplicationDatabase(databasePath, {
    uid: apiUid,
    gid,
    createOnly: true,
  });
  const db = new RendererDatabase(databasePath);
  try {
    db.migrate();
    db.users.insertInvitation({
      id: "owner",
      role: "admin",
      displayName: "Owner",
      createdBy: "test",
      timestamp: new Date().toISOString(),
    });
    const store = new RendererFontStore(
      db,
      storageRoot,
      2 ** 24,
      0,
      undefined,
      { workerUid },
    );
    const bytes = readFileSync("tests/fixtures/managed-fonts/Axis.ttf");
    const digest = sha256Hex(bytes);
    const { id } = await store.upload(
      "owner",
      {
        filename: "Axis.ttf",
        version: "1",
        licenseName: "fixture",
        licenseText: "test\n",
      },
      bytes,
    );
    const row = store.inspect("owner", id);
    assert.equal(row.scope, "private");
    assert.equal(row.sha256, digest);
    assert.deepEqual(
      row.faces.map((face) => face.family),
      ["ProofAxis"],
    );
    assert.equal(sha256Hex(bytes), digest);
    assert.deepEqual(
      readFileSync(resolve(storageRoot, "fonts", digest)),
      bytes,
    );
  } finally {
    db.close();
  }
} else {
  assert.equal(role, "worker");
  assert.equal(process.geteuid(), workerUid);
  const image = process.env.FONT_INSPECTION_TEST_IMAGE;
  assert.match(image, /^sha256:[0-9a-f]{64}$/);
  const deadline = Date.now() + 30000;
  let candidate;
  while (!(candidate = await nextFontRequest(storageRoot, apiUid))) {
    assert(Date.now() < deadline, "No live API request");
    await delay(100);
  }
  assert.equal(await nextFontRequest(storageRoot, workerUid), undefined);
  const workspace = resolve(storageRoot, ".zip-intake", candidate.slot, "work");
  for (const name of ["upload", "font-request"]) {
    const info = statSync(resolve(workspace, name));
    assert.equal(info.uid, apiUid);
    assert.equal(info.gid, gid);
    assert.equal(info.mode & 0o777, 0o640);
  }
  const db = new RendererDatabase(databasePath);
  try {
    assert.equal(
      await processFontRequest(
        db,
        {
          databasePath,
          storageRoot,
          image,
          fontInspection: { apiUid },
          seccompProfile: resolve("deploy/security/seccomp.json"),
          containerUid: 10000,
          containerGid: 10000,
          jobTimeoutMs: 60000,
        },
        candidate,
        globalThis.AbortSignal.timeout(80000),
      ),
      true,
    );
    for (const suffix of ["", ".new"])
      assert(!existsSync(resolve(storageRoot, ".font-inspection" + suffix)));
  } finally {
    db.close();
  }
}
