// Only inside the locked, disposable serving-A callback. No release switch,
// updater selection, settings restoration or recovery journal acknowledgement.
import assert from "node:assert/strict";
import {
  cp,
  lstat,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { httpSocketUnit } from "../../scripts/http-services.mjs";
import {
  requireUpdateIdle,
  restoreHost,
  restorePending,
} from "../../scripts/restore-host.mjs";
import { readSetupDatabase } from "../../scripts/server-setup-state.mjs";
import { setupRuntimeUnits } from "../../scripts/server-setup-units.mjs";
import {
  digest,
  mounts,
  recoveryPolicy,
  tree,
} from "../../scripts/update-recovery.mjs";
import {
  readRecoveryDatabase,
  verifyPredecessorFixture,
  verifiedOwnerSession,
} from "../predecessor-recovery.mjs";
import { ciHostname, standaloneSmokeArgs } from "../standalone-fixture.mjs";
import { checkPredecessorHost } from "./https-predecessor-guest.mjs";

const database = "renderer.sqlite3";
const sentinel = "storage/update-e2e-sentinel";
const extra = "storage/ci-after-a-point";
const { maxEntries } = recoveryPolicy();
const absent = (path) => assert.rejects(lstat(path), { code: "ENOENT" });
// Classic can still have HTTP activation sockets. Stop these with their
// services and let the existing restore helper start the sockets first.
const consumers = [...setupRuntimeUnits, "latex-renderer-admin-web.service"];
const allowed = new Set([
  ...consumers,
  ...consumers.map(httpSocketUnit).filter(Boolean),
  "latex-renderer-backup-control.socket",
]);

async function ownerLogin(fixture) {
  const { session, csrf, csrfToken } = await verifiedOwnerSession({
    fixture,
    passwordFile: "/etc/latex-renderer/ci/password",
  });
  assert(csrfToken && csrf === "__Host-latex_renderer_csrf=" + csrfToken);
  const origin = "https://" + ciHostname;
  const response = await globalThis.fetch(origin + "/auth/logout", {
    method: "POST",
    headers: {
      Origin: origin,
      Cookie: session + "; " + csrf,
      "X-CSRF-Token": csrfToken,
    },
    redirect: "error",
    signal: globalThis.AbortSignal.timeout(15000),
  });
  assert.equal(response.status, 204);
}

// The installed smoke checks the PDF and PNG, deletes the Job and revokes
// its temporary key before returning. Require the new history row as well.
function jobs(path) {
  return readSetupDatabase(path, (db) =>
    db
      .prepare(
        `
    SELECT j.id, j.user_id, j.render_status, j.status,
           s.purpose, s.status AS account, k.revoked_at
    FROM jobs j JOIN service_accounts s ON s.id=j.service_account_id
    JOIN api_keys k ON k.id=j.api_key_id AND k.service_account_id=s.id
    ORDER BY j.id
  `,
      )
      .all(),
  );
}

function smoke(run, path, owner, original) {
  const ids = new Set(original.map(({ id }) => id));
  assert.deepEqual(
    jobs(path).map(({ id }) => id),
    [...ids],
  );
  run("/usr/bin/env", standaloneSmokeArgs, { stdio: "pipe" });
  const created = jobs(path).filter(({ id }) => !ids.has(id));
  assert.equal(created.length, 1);
  const [job] = created;
  assert(
    job.user_id === owner &&
      job.purpose === "production-smoke" &&
      job.render_status === "succeeded" &&
      ["deleting", "deleted"].includes(job.status) &&
      job.account === "disabled" &&
      job.revoked_at,
  );
  return job.id;
}

async function verifyInstalled(data, manifest) {
  const storage = await tree(join(data, "storage"), maxEntries);
  assert.deepEqual(storage.directories, manifest.directories);
  assert.deepEqual(
    [...storage.files.map(({ path }) => "storage/" + path), database],
    manifest.files.map(({ path }) => path),
  );
  for (const { path, bytes, sha256 } of manifest.files)
    assert.deepEqual(await digest(join(data, path)), { bytes, sha256 });
  await absent(join(data, extra));
  for (const suffix of ["-wal", "-shm", "-journal"])
    await absent(join(data, database + suffix));
}

// Both fixed destinations are inside the guest's /var/lib volume. Prepare
// permissions privately and keep the old pair until both replacements pass.
async function replaceData(host, recovered, manifest, recheck) {
  const { data } = host;
  const storage = join(data, "storage");
  assert.equal(await realpath(data), data);
  await absent(join(storage, ".renderer-output-work"));
  await tree(storage, maxEntries);
  await absent(join(data, database + "-journal"));
  const mounted = await mounts();
  const originals = ["storage", database];
  for (const suffix of ["", "-wal", "-shm"]) {
    const name = database + suffix;
    const info = await lstat(join(data, name)).catch((error) => {
      if (!suffix || error.code !== "ENOENT") throw error;
    });
    if (!info) continue;
    assert(info.isFile() && info.nlink === 1);
    if (suffix) originals.push(name);
  }
  for (const name of originals) assert(!mounted.includes(join(data, name)));
  const work = await mkdtemp(join(dirname(data), "ci-a-restore-"));
  const moves = [];
  let added = false;
  const move = async (from, to) => {
    await rename(from, to);
    moves.push({ from, to });
  };
  try {
    for (const name of [database, "storage"])
      await cp(join(recovered, name), join(work, name), { recursive: true });
    await host.prepare(join(work, database), join(work, "storage"));
    await verifyInstalled(work, manifest);
    await recheck();
    host.assertStopped();
    const marker = join(data, sentinel);
    const info = await lstat(marker);
    assert(info.isFile() && info.nlink === 1);
    await writeFile(join(data, extra), "after", { flag: "wx", mode: 0o600 });
    added = true;
    await move(marker, join(work, "original-sentinel"));
    await writeFile(marker, "after", { flag: "wx", mode: 0o600 });
    assert.equal(await readFile(marker, "utf8"), "after");
    for (const name of originals)
      await move(join(data, name), join(work, "old-" + name));
    for (const name of [database, "storage"])
      await move(join(work, name), join(data, name));
    host.assertStopped();
    await verifyInstalled(data, manifest);
  } catch (error) {
    for (const { from, to } of moves.reverse()) await rename(to, from);
    if (added) await rm(join(data, extra));
    throw error;
  } finally {
    await rm(work, { recursive: true });
  }
}

export async function rehearseEncryptedRestore(
  { root, target, run, fixture, data, maintenance, httpsBuilds },
  { recovered, point, schema, recheck },
) {
  const architecture = await checkPredecessorHost(root, target);
  const { version, commit } = httpsBuilds.previous;
  const manifest = JSON.parse(
    await readFile(join(recovered, "manifest.json"), "utf8"),
  );
  assert.deepEqual(point.release, { version, commit });
  assert.deepEqual(manifest.release, point.release);
  assert(
    point.storageIncluded === true && point.applicationSchemaVersion === schema,
  );
  assert(
    point.format === 1 &&
      manifest.format === 1 &&
      manifest.id === point.id &&
      manifest.createdAt === point.createdAt,
  );
  await absent(join(recovered, extra));
  const snapshot = join(recovered, database);
  const expected = readRecoveryDatabase(snapshot, fixture.job.id);
  await verifyPredecessorFixture(fixture, schema, snapshot);
  const original = jobs(snapshot);
  assert(original.some(({ id }) => id === fixture.job.id));
  assert(
    original.some(
      ({ id, user_id, purpose, render_status }) =>
        id !== fixture.job.id &&
        user_id === fixture.owner.id &&
        purpose === "production-smoke" &&
        render_status === "succeeded",
    ),
  );
  const check = async () => {
    assert(maintenance.paused("latex-renderer-update-refresh.timer"));
    await recheck();
    await requireUpdateIdle();
    assert(!(await restorePending()));
  };
  await check();
  const host = restoreHost();
  const live = join(host.data, database);
  const render = () => smoke(run, live, fixture.owner.id, original);
  const discarded = render();
  await check();
  host.available();
  const units = host.active();
  assert(units.every((unit) => allowed.has(unit)));
  assert(units.includes("latex-renderer-worker.service"));
  try {
    run("/usr/bin/systemctl", ["stop", ...units], { stdio: "pipe" });
    host.assertStopped();
    await replaceData(host, recovered, manifest, check);
  } finally {
    await host.resume(units);
  }
  assert.deepEqual(host.active(), units);
  run(
    "/usr/local/bin/node",
    [
      "/opt/latex-renderer/current/deploy/scripts/http-services.mjs",
      "ready",
      "latex-renderer-worker.service",
      "latex-renderer-standalone-gateway.service",
    ],
    { stdio: "pipe" },
  );
  await check();
  assert(
    isDeepStrictEqual(readRecoveryDatabase(live, fixture.job.id), expected),
  );
  assert((await readFile(join(host.data, sentinel), "utf8")) === data);
  await ownerLogin(fixture);
  assert.notEqual(render(), discarded);
  await verifyPredecessorFixture(fixture, schema, live);
  await check();
  // Project only fields already bound to the fresh point and verified A.
  return {
    architecture,
    version,
    commit,
    digest: httpsBuilds.previous.digest,
    recovery: point.id,
    ciphertext: point.archive.sha256,
    sqliteUserVersion: expected.sqliteUserVersion,
    schema: expected.applicationSchemaVersion,
    storageFiles: manifest.files.length - 1,
    database: true,
    ownerLogin: true,
    logout: true,
    freshRender: true,
    prerequisitesOnly: true,
    published: false,
    qualified: false,
  };
}
