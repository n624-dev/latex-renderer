import assert from "node:assert/strict";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { RendererDatabase } from "@latex-renderer/database";
import {
  bindFontSupply,
  openFontWorkspace,
  parseDispatch,
  readFontTransfer,
  readOwnedFile,
  requestLimit,
} from "@latex-renderer/database/font-handoff";
import { intakeSlots } from "@latex-renderer/zip-validation";
import { sha256Hex } from "@latex-renderer/shared";
import { prepareApplicationDatabase } from "../../scripts/application-database-file.mjs";
import { fixtureAdmission } from "./font-handoff-proof.mjs";
import { runDocker } from "../../../apps/renderer-worker/dist/docker.js";
import { dispatchFontSupply } from "../../../packages/renderer-core/dist/font-supply-dispatch.js";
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

assert.equal(process.execPath, "/usr/lib/n624-latex/runtime/bin/node");
assert.equal(process.env.RENDERER_RUNTIME_MODE, "classic");
assert.equal(process.env.DOCKER_CONTEXT, undefined);
const observations = [];

function absent(path) {
  assert.throws(() => lstatSync(path), { code: "ENOENT" });
}

function checkWorkspaces() {
  for (const slot of intakeSlots)
    absent(resolve(storageRoot, ".zip-intake", slot, "work"));
}

const identity = (bytes) => ({ size: bytes.length, sha256: sha256Hex(bytes) });

async function publish({ input, review, expected }) {
  const artifact = Buffer.from(input, "base64");
  const dispatch = () =>
    dispatchFontSupply(
      { storageRoot, workerUid, minFreeStorageBytes: 0 },
      () => review,
      Buffer.from(artifact),
      globalThis.AbortSignal.timeout(120000),
    );
  const result = await dispatch();
  checkWorkspaces();
  assert.deepEqual(result.provenance, review.supply);
  assert.equal(result.reviewSha256, review.reviewSha256);
  const { member, entry } = result.provenance;
  const archive = member !== null;
  if (archive) {
    assert.equal(result.member, member);
    assert(
      Buffer.isBuffer(result.artifactBytes) &&
        result.artifactBytes.equals(artifact),
    );
    assert.deepEqual(identity(result.artifactBytes), entry.source.artifact);
    assert.equal(entry.license.basis, "review");
  } else assert.deepEqual(result.originalBytes, artifact);
  assert.deepEqual(identity(result.originalBytes), entry.original);
  const { bytes, optionsBytes, receipt, frame, glyphs, engines, inspection } =
    result;
  const { format } = expected;
  const unchanged = format === "debian";
  const webFormat = format === "zip" ? "woff2" : format;
  assert(Buffer.isBuffer(frame));
  if (unchanged) {
    assert.equal(optionsBytes, null);
    assert.equal(receipt, null);
    assert.equal(glyphs, null);
    assert(bytes.equals(result.originalBytes));
  } else {
    assert(Buffer.isBuffer(optionsBytes) && Buffer.isBuffer(receipt));
  }
  assert.deepEqual(inspection, {
    filename: archive ? "Published.ttf" : "Axis.ttf",
    original: entry.original,
    output: identity(bytes),
    faces: expected.faces,
    unpack: unchanged
      ? null
      : {
          format: webFormat,
          tool: {
            name: "sfnt-unpack",
            version: webFormat === "woff" ? "1" : "2",
          },
          options: identity(optionsBytes),
        },
  });
  if (format === "woff" || unchanged)
    assert.deepEqual(
      bytes,
      readFileSync("tests/fixtures/managed-fonts/Axis.ttf"),
    );
  const lf = Buffer.from("\n");
  const observed = {
    format,
    ...(archive && {
      source: entry.source.source,
      artifact: identity(result.artifactBytes),
      memberSha256: sha256Hex(result.member),
      grants: Object.keys(entry.license.rights)
        .filter((key) => entry.license.rights[key] === "allow")
        .sort(),
    }),
    original: identity(result.originalBytes),
    output: identity(bytes),
    options: unchanged ? null : JSON.parse(optionsBytes.toString()),
    recipe: unchanged ? null : identity(optionsBytes),
    receipt: unchanged ? null : receipt.toString("latin1"),
    responseSha256: sha256Hex(
      unchanged ? frame : Buffer.concat([receipt, lf, frame, lf, bytes]),
    ),
    faces: inspection.faces,
    glyphs,
    engines,
  };
  assert.deepEqual(observed, expected);
  await assert.rejects(dispatch(), { code: "FONT_UNAVAILABLE" });
  checkWorkspaces();
  observations.push({ ...observed, replayRejected: true });
}

if (role === "api") {
  assert.equal(process.geteuid(), apiUid);
  assert.equal(process.env.DOCKER_HOST, undefined);
  const cases = JSON.parse(readFileSync(0, "utf8"));
  assert.deepEqual(
    cases.map((c) => c.expected.format),
    ["woff", "woff2", "zip", "debian"],
  );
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
    checkWorkspaces();
    for (const item of cases) await publish(item);
    assert.deepEqual(
      db.raw
        .prepare("SELECT id FROM font_versions")
        .all()
        .map((row) => row.id),
      [id],
    );
    assert.deepEqual(readdirSync(resolve(storageRoot, "fonts")), [digest]);
    assert.deepEqual(store.inspect("owner", id), row);
  } finally {
    db.close();
  }
} else {
  assert.equal(role, "worker");
  assert.equal(process.geteuid(), workerUid);
  const reviews = JSON.parse(readFileSync(0, "utf8"));
  assert.deepEqual(
    reviews.map((r) => r.supply.entry.filename),
    ["Axis.woff", "Axis.woff2", "Published.woff2", "Published.ttf"],
  );
  assert.equal(new Set(reviews.map((r) => r.claimId)).size, reviews.length);
  const image = process.env.FONT_INSPECTION_TEST_IMAGE;
  assert.match(image, /^sha256:[0-9a-f]{64}$/);
  assert.equal(process.env.FONT_INSPECTION_REQUIRED, "1");
  assert.equal(
    process.env.DOCKER_HOST,
    "unix:///run/user/" + workerUid + "/docker.sock",
  );
  const proof = "/var/lib/font-proof/";
  const images = JSON.parse(readFileSync(proof + "images.json", "utf8"));
  assert.equal(image, readFileSync(proof + "candidate.id", "utf8").trim());
  assert.equal(image, images.candidate.image);
  const config = {
    databasePath,
    storageRoot,
    image,
    fontInspection: { apiUid },
    seccompProfile: resolve("deploy/security/seccomp.json"),
    containerUid: 10000,
    containerGid: 10000,
    jobTimeoutMs: 60000,
  };
  assert.equal(
    sha256Hex(readFileSync(config.seccompProfile)),
    images.seccompSha256,
  );
  assert.equal(
    sha256Hex(readFileSync("apps/renderer-worker/dist/font-inspection.js")),
    images.workerSha256,
  );
  assert.equal(
    sha256Hex(
      readFileSync("apps/renderer-worker/dist/font-archive-inspection.js"),
    ),
    images.archiveWorkerSha256,
  );
  assert.equal(
    sha256Hex(
      readFileSync("packages/database/dist/font-archive-inspection.js"),
    ),
    images.archiveVerifierSha256,
  );
  async function checkReader() {
    assert.equal(
      (await runDocker(["info", "--format", "{{.ID}}"])).trim(),
      images.daemon,
    );
    assert.equal(
      (
        await runDocker([
          "ps",
          "-aq",
          "--filter",
          "name=^/latex-render-font-inspection-g0$",
        ])
      ).trim(),
      "",
    );
    for (const suffix of ["", ".new"])
      absent(resolve(storageRoot, ".font-inspection" + suffix));
  }

  const seen = new Set();
  async function next(review, count = 1) {
    const format = review?.supply.entry.filename ?? "Axis.ttf";
    console.error("font-handoff waiting", format, count);
    const deadline = Date.now() + 30000;
    let candidate;
    while (!(candidate = await nextFontRequest(storageRoot, apiUid))) {
      assert(Date.now() < deadline, "No live API request");
      await delay(100);
    }
    assert.equal(await nextFontRequest(storageRoot, workerUid), undefined);
    const workspace = resolve(
      storageRoot,
      ".zip-intake",
      candidate.slot,
      "work",
    );
    for (const name of ["upload", "font-request"]) {
      const info = lstatSync(resolve(workspace, name));
      assert(info.isFile());
      assert.equal(info.uid, apiUid);
      assert.equal(info.gid, gid);
      assert.equal(info.mode & 0o777, 0o640);
    }
    const directory = await openFontWorkspace(
      storageRoot,
      candidate.slot,
      apiUid,
    );
    try {
      const data = await readOwnedFile(
        directory,
        "font-request",
        apiUid,
        requestLimit,
      );
      assert.equal(sha256Hex(data), candidate.digest);
      const request = parseDispatch(data);
      assert(!seen.has(request.attempt));
      seen.add(request.attempt);
      if (review) {
        const { member, entry } = review.supply;
        assert.equal(
          request.kind,
          member === null ? "font-supply-v1" : "font-archive-v1",
        );
        if (member !== null)
          assert.deepEqual(request.files, [
            {
              filename:
                entry.source.source === "debian-main"
                  ? "artifact.deb"
                  : "artifact.zip",
              ...entry.source.artifact,
            },
          ]);
        const bound = bindFontSupply(() => review);
        bound.checkRequest(request);
        await readFontTransfer(directory, apiUid, request, bound.header);
      } else {
        assert(!("kind" in request));
        assert.equal(request.files[0].filename, "Axis.ttf");
      }
    } catch (error) {
      await directory.close();
      throw error;
    }
    // Keep the original workspace pinned. Recursive cleanup can remove
    // font-result while the previous request is still visible to a scan.
    return { candidate, directory, format, count };
  }

  async function complete(
    { candidate: pending, directory, format, count },
    admission,
  ) {
    try {
      console.error("font-handoff dispatch", format, count);
      assert.equal(
        await processFontRequest(db, config, pending, shutdown, admission),
        true,
      );
      const deadline = Date.now() + 30000;
      while ((await directory.stat()).nlink !== 0) {
        shutdown.throwIfAborted();
        assert(
          Date.now() < deadline,
          "API did not remove the completed workspace",
        );
        await delay(20);
      }
      console.error("font-handoff removed", format, count);
    } finally {
      await directory.close();
    }
  }

  await checkReader();
  const candidate = await next();
  const db = new RendererDatabase(databasePath);
  const shutdown = globalThis.AbortSignal.timeout(80000);
  try {
    await complete(candidate);
    await checkReader();
    for (const review of reviews) {
      const { admission: fixture, claims } = fixtureAdmission(review);
      const admission = { ...fixture, db, signal: shutdown };
      for (const count of [1, 2]) {
        await complete(await next(review, count), admission);
        assert.equal(claims.length, count);
        await checkReader();
      }
      assert.deepEqual(claims, [true, false]);
      const { member, entry } = review.supply;
      observations.push({
        format:
          member === null
            ? entry.filename.split(".").at(-1)
            : entry.source.source === "debian-main"
              ? "debian"
              : "zip",
        claims,
        removed: true,
      });
    }
  } finally {
    db.close();
  }
}
console.log(JSON.stringify(observations));
