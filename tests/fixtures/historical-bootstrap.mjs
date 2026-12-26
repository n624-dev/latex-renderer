// Run the tagged controller on a private socket while separate processes
// publish, die and resume the real host policy transaction.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { registerHooks } from "node:module";
import { join } from "node:path";
import process from "node:process";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { readControllerState } from "../../deploy/scripts/updater-activation.mjs";
import {
  UpdaterSlots,
  updaterEnvelope,
} from "../../deploy/scripts/updater-slots.mjs";
import { managedStable } from "./managed-version.ts";

process.umask(0o022);
const [root, point] = process.argv.slice(2);
const cwd = process.cwd();
const run = (phase, pid) =>
  promisify(execFile)(
    process.execPath,
    [
      "tests/fixtures/bootstrap-interruption.mjs",
      root,
      phase,
      ...(pid ? [pid] : []),
    ],
    { cwd, timeout: 10_000 },
  );
await run("historical");
const slots = new UpdaterSlots(root);
const releases = join(root, "releases");
const source = join(releases, "old");
await mkdir(source, { recursive: true });
const older = point === "older";
const tag = older ? "v1.7.8" : "v1.7.4";
const version = older ? "1.7.7" : managedStable;
const inventory = "deploy/updater-files.json";
const files = JSON.parse(execFileSync("git", ["show", tag + ":" + inventory]));
execFileSync("tar", ["-x", "-C", source], {
  input: execFileSync("git", ["archive", tag, inventory, ...files], {
    maxBuffer: 8 << 20,
  }),
});
await symlink(source, join(root, "current"));
const previous = await slots.stage(
  source,
  await updaterEnvelope(source, {
    version: tag.slice(1),
    commit: execFileSync("git", ["rev-list", "-1", tag], {
      encoding: "utf8",
    }).trim(),
  }),
);
await slots.nominate(previous);
if (point === "begin") {
  await assert.rejects(run("begin", "0"), { signal: "SIGKILL" });
  assert.ok((await slots.state()).pending);
  await run("bootstrap-boot");
  assert.equal((await slots.state()).current, previous);
}

const pid = String(process.pid);
const token = "a".repeat(40);
const tokenFile = join(root, "token");
await writeFile(tokenFile, token);
const socketPath = `/proc/${pid}/cwd/manager.sock`;
const manager = join(root, "manager");
const slot = join(root, "slots", previous);
process.chdir(slot);
process.env.UPDATE_MANAGER_TOKEN_FILE = tokenFile;
delete process.env.LISTEN_FDS;
registerHooks({
  load(url, context, next) {
    const result = next(url, context);
    if (url.endsWith("/update-manager.mjs"))
      result.source = result.source
        .toString()
        .replaceAll("/run/latex-renderer/", `/proc/${pid}/cwd/`)
        .replace("update-manager.sock", "manager.sock")
        .replaceAll("/var/lib/latex-renderer/update-manager", manager)
        .replaceAll("/opt/latex-renderer", root);
    if (url.endsWith("/updater-status.mjs"))
      result.source = result.source
        .toString()
        .replaceAll('"/opt/latex-renderer/updater", 0', JSON.stringify(root));
    if (url.endsWith("/mutation-lock.mjs"))
      result.source = result.source
        .toString()
        .replace(
          "openHostMutationLockForPath(HOST_MUTATION_DIRECTORY, 0)",
          `open(${JSON.stringify(join(root, "lock"))}, "a+")`,
        );
    return result;
  },
});
const reply = Promise.withResolvers();
globalThis.fetch = async (url) => {
  if (url.endsWith("/git/ref/tags/v" + version))
    return globalThis.Response.json({
      object: { type: "commit", sha: "a".repeat(40) },
    });
  assert.ok(url.endsWith("/releases/tags/v" + version));
  if (point === "intent") await reply.promise;
  return globalThis.Response.json({
    tag_name: "v" + version,
    draft: false,
    prerelease: false,
    immutable: true,
    assets: older
      ? [
          {
            name: "latex-renderer-server-1.7.7.tar.gz",
            browser_download_url:
              "https://github.com/n624-dev/latex-renderer/releases/download/v1.7.7/latex-renderer-server-1.7.7.tar.gz",
            digest: "sha256:" + "a".repeat(64),
            size: 1,
          },
        ]
      : [{ name: `latex-renderer-server-${version}-managed.tar.gz` }],
  });
};
await import(join(slot, "deploy/scripts/update-manager.mjs"));
if (point === "policy") {
  const failure = await run(point, pid).catch((error) => error);
  const selected = await slots.state();
  assert.equal(
    selected.current,
    previous,
    "policy race must abort before switching",
  );
  assert.match(
    failure.stderr,
    /Keep updates in Check and notify only until application cutover/,
  );
  await assert.rejects(readFile(join(root, "host-policy-bootstrap.json")), {
    code: "ENOENT",
  });
  assert.equal(selected.pending, null);
  assert.equal(selected.candidate, null);
  assert.deepEqual(JSON.parse(await readFile(join(root, "units.json"))), {
    socket: true,
    service: true,
  });
  const state = await readControllerState({
    full: true,
    tokenFile,
    socketPath,
  });
  assert.equal(state.policy.mode, "automatic");
  process.exit(0);
}
if (point !== "begin") {
  await assert.rejects(run("intent", pid), { signal: "SIGKILL" });
} else {
  // Boot started the restored controller before the independent job ran.
  await writeFile(
    join(root, "units.json"),
    JSON.stringify({ socket: true, service: true }),
  );
}
const intent = join(root, "host-policy-bootstrap.json");
await readFile(intent);
const state = () => readControllerState({ full: true, tokenFile, socketPath });
assert.equal((await state()).lastError, null);
await new Promise((resolve, reject) => {
  const req = request(
    {
      socketPath,
      path: point === "rollback" ? "/v1/rollback" : "/v1/apply",
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
    },
    (res) => {
      assert.equal(res.statusCode, 202);
      res.resume().once("end", resolve);
    },
  );
  req.once("error", reject);
  req.end(JSON.stringify(point === "rollback" ? {} : { version }));
});
const deadline = performance.now() + 15_000;
const releaseAt = performance.now() + 2_000;
let failed;
while (performance.now() < deadline) {
  failed = await state();
  if (performance.now() >= releaseAt) reply.resolve();
  // Tagged controllers read the outcome before slot verification and the ID after it.
  if (
    failed.activeOperationId === null &&
    failed.lastOperationOutcome === "failed"
  )
    break;
  await delay(20);
}
assert(
  failed?.activeOperationId === null &&
    failed.lastOperationOutcome === "failed",
  "Historical operation did not finish: " +
    JSON.stringify({
      activeOperationId: failed?.activeOperationId,
      outcome: failed?.lastOperationOutcome,
      lastError: failed?.lastError,
    }),
);
assert.ok(
  failed.lastError.includes(
    point === "rollback"
      ? "No previous known-good application release is available. Application-only rollback is unavailable. Use the full recovery procedure."
      : older
        ? "Installing an older release requires a schema-compatible rollback or recovery"
        : `has no latex-renderer-server-${version}.tar.gz asset`,
  ),
  failed.lastError,
);
const journal = join(manager, "operations", failed.lastOperationId + ".json");
const entry = await readFile(journal);
const operation = JSON.parse(entry);
assert.equal(operation.expectedUpdater, null);
// Even with the same authenticated error, do not retire the intent if
// deployment may have started, or if the journal and state disagree.
for (const change of [
  { expectedUpdater: failed.updater.running },
  { error: "other failure" },
]) {
  await writeFile(journal, JSON.stringify({ ...operation, ...change }));
  await assert.rejects(
    run("bootstrap-resume", pid),
    /finish any application operation first/,
  );
  await readFile(intent);
}
await writeFile(journal, entry);
await run("bootstrap-resume", pid);
await assert.rejects(readFile(intent), { code: "ENOENT" });
assert.equal((await slots.state()).current, previous);
assert.equal((await state()).lastError, failed.lastError);
assert.deepEqual(await readFile(journal), entry);
await assert.rejects(
  run("intent", pid),
  /finish any application operation first/,
);
await assert.rejects(readFile(intent), { code: "ENOENT" });
process.exit(0);
