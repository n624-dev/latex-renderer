import { managedStable as version } from "./managed-version.ts";
import { spawnSync } from "node:child_process";
import { readControllerState } from "../../deploy/scripts/updater-activation.mjs";
import process from "node:process";
import assert from "node:assert/strict";
import { fstatSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, open, readFile, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { join } from "node:path";
import {
  UpdaterSlots,
  updaterEnvelope,
} from "../../deploy/scripts/updater-slots.mjs";
import { manualTransport } from "../../deploy/scripts/updater-slot-entry.mjs";

process.umask(0o022);
const [root, phase, pid] = process.argv.slice(2);
const policy = join(root, "host-mutation-v1");
const mutation = join(root, "mutation");
const settings = join(root, "settings");
const tools = join(root, "tools");
const commit = "a".repeat(40);
const source = join(root, "source");
const live = join(root, "units.json");
const slotEntry = join(tools, "latex-renderer-updater-slot-entry.mjs");
const verified = join(root, "host-policy-verified.json");
const slots = new UpdaterSlots(root);
function interrupt(name) {
  if (name === phase) process.kill(process.pid, "SIGKILL");
}

// Run the package publisher and its physical writes in a private host tree.
registerHooks({
  load(url, context, next) {
    const result = next(url, context);
    if (url.endsWith("/upgrade-updater.mjs"))
      result.source = result.source
        .toString()
        .replace(
          "HOST_MUTATION_DIRECTORY, 0",
          "HOST_MUTATION_DIRECTORY, process.getuid()",
        )
        .replace("/opt/latex-renderer/updater", root)
        .replace("/etc/systemd/system", join(root, "system"));
    if (url.endsWith("/mutation-lock.mjs"))
      result.source = result.source
        .toString()
        .replace("/run/latex-renderer-mutation", mutation)
        .replace("/run/latex-renderer", mutation);
    if (url.endsWith("/server-install-files.mjs"))
      result.source = result.source
        .toString()
        .replace("/etc/latex-renderer", settings)
        .replace(
          "installationJournalSlots)",
          "installationJournalSlots, process.getuid())",
        );
    if (url.endsWith("/server-install-store.mjs"))
      result.source = result.source
        .toString()
        .replace('parent === "/"', "parent === " + JSON.stringify(root))
        .replace("gid: this.uid", "gid: process.getgid()");
    if (url.endsWith("/host-mutation-boot.mjs"))
      result.source = result.source
        .toString()
        .replaceAll("/opt/latex-renderer/updater", root)
        .replaceAll("/usr/local/libexec", tools)
        .replaceAll("uid = 0", "uid = process.getuid()")
        .replace('directory !== "/"', "directory !== " + JSON.stringify(root))
        .replace(
          "await rename(temporary, path);",
          `await rename(temporary, path);
          if (path === ${JSON.stringify(slotEntry)}) globalThis.interruptBootstrap?.("partial");
          if (path === ${JSON.stringify(verified)}) globalThis.interruptBootstrap?.("commit");`,
        );
    return result;
  },
});
const { controller, runBootstrap } =
  await import("../../deploy/scripts/upgrade-updater.mjs");
const { hostPolicyJournal } =
  await import("../../deploy/scripts/host-mutation-boot.mjs");
const retry = phase.startsWith("bootstrap-") || phase === "recover";
if (!retry && !pid && phase !== "upgrade") {
  await slots.initialize();
  await mkdir(mutation, { mode: 0o750 });
  await writeFile(join(mutation, "mutation.lock"), "", { mode: 0o440 });
  await mkdir(policy);
  await mkdir(tools);
  const journal = await hostPolicyJournal();
  await journal.begin("installer", []);
  await journal.publish(slotEntry, "previous");
  await journal.publish(
    join(tools, "privileged-runtime.py"),
    "previous",
    0o755,
  );
  for (const name of ["activation", "transport"])
    await journal.publish(
      join(tools, "latex-renderer-updater-" + name + ".mjs"),
      "previous",
    );
  await journal.publish(
    join(tools, "install-github-cli.py"),
    "previous",
    0o755,
  );
  await journal.commit();
  await writeFile(
    join(policy, "policy-version"),
    phase === "future" ? "2\n" : "1\n",
  );
  const bundle = {
    "privileged-runtime.py": "target",
    "install-github-cli.py": "target",
  };
  const files = [];
  await mkdir(join(source, "deploy/scripts"), { recursive: true });
  for (const name of [
    "update-manager",
    "update-manager-helper",
    "updater-slot-entry",
    "updater-transport",
    "updater-activation",
    "host-tools",
  ]) {
    const file = "deploy/scripts/" + name + ".mjs";
    files.push(file);
    await writeFile(
      join(source, file),
      name === "host-tools"
        ? "export default " + JSON.stringify(bundle) + ";\n"
        : "target",
    );
  }
  await writeFile(
    join(source, "deploy/updater-files.json"),
    JSON.stringify(files),
  );
  const envelope = await updaterEnvelope(source, { version, commit });
  await writeFile(
    join(source, ".latex-renderer-updater.json"),
    JSON.stringify(envelope),
  );
  if (phase !== "historical")
    await slots.nominate(
      await slots.stage(source, { ...envelope, version: "1.7.8" }),
    );
  await writeFile(
    live,
    JSON.stringify({ socket: true, service: phase !== "cold" }),
  );
}
if (phase === "historical") process.exit(0);
// Same kernel lock and inherited-description lookup as the package, with
// both runtime names mapped to the private fixture's protected entry.
const { acquireMutationLockOnHandle, sameInode } =
  await import("../../deploy/scripts/mutation-lock.mjs");
const lockPath = join(mutation, "mutation.lock");
const held = await acquireMutationLockOnHandle(await open(lockPath, "r"));
const unlocked = phase === "bootstrap-unlocked" && (await open(lockPath, "r"));
globalThis[Symbol.for("latex-renderer.admission")] = (fd) =>
  sameInode(fstatSync(fd), fstatSync(held.fd))
    ? (unlocked || held).fd
    : undefined;
if (phase === "cleanup") {
  await mkdir(join(root, "system"));
  const retained = join(root, "bootstrap-recovery");
  await mkdir(retained);
  const commands = [];
  for (let attempt = 0; attempt < 2; attempt++)
    await runBootstrap(slots, ["bootstrap-resume"], {
      systemctl: (verb) => commands.push(verb),
    });
  assert.deepEqual(commands, ["daemon-reload"]);
  await assert.rejects(readFile(retained), { code: "ENOENT" });
  process.exit(0);
}
globalThis.interruptBootstrap = interrupt;
const units = JSON.parse(await readFile(live));
const transport = manualTransport((verb, unit, property) => {
  const key = unit.split(".").at(-1);
  if (verb === "show") {
    if (property === "--property=MainPID") return units.service ? "42" : "0";
    if (property === "--property=UnitFileState") return "disabled";
    return units[key] ? "active" : "inactive";
  }
  if (verb === "start" && key === "service") {
    const state = JSON.parse(readFileSync(join(root, "state.json")));
    assert(!state.pending || transport.activating);
    assert(units.socket);
  }
  units[key] = verb === "start";
  writeFileSync(live, JSON.stringify(units));
  if (verb === "stop") interrupt(key);
});
transport.provision = (timeout) => {
  if (!units.badGuard) return;
  const failure = units.badGuard;
  assert.equal(timeout, failure === "retry" ? 15_000 : 60_000);
  delete units.badGuard;
  if (failure === "transient") units.badGuard = "retry";
  writeFileSync(live, JSON.stringify(units));
  if (failure !== "retry")
    throw Object.assign(
      new Error("Check the boot provider"),
      failure === "guard" ? { status: 1 } : { code: "ETIMEDOUT", status: null },
    );
};
if (pid) {
  // The test already runs as the owner of the disposable controller state.
  const reader = readFileSync(
    "deploy/scripts/prepare-legacy-upgrade.py",
    "utf8",
  ).replace("/var/lib/latex-renderer/update-manager", join(root, "manager"));
  transport.readPolicy = () => {
    assert.deepEqual(units, { socket: false, service: false });
    const result = spawnSync("/usr/bin/python3", [
      "-I",
      "-B",
      "-S",
      "-c",
      reader + "\nexec(STATE_PROGRAM)",
      "read",
    ]);
    assert.equal(result.status, 0, result.stderr.toString());
    return JSON.parse(result.stdout);
  };
  transport.checkFailure = (id, error) =>
    spawnSync(
      "/usr/bin/python3",
      ["-I", "-B", "-S", "-c", reader + "\nexec(STATE_PROGRAM)", "recover"],
      { input: JSON.stringify([id, error]), timeout: 5_000 },
    ).status === 0;
  globalThis[Symbol.for("latex-renderer.transport")] = transport;
}
const args = retry
  ? [unlocked ? "bootstrap-resume" : phase]
  : ["upgrade", version];
const activation = () =>
  runBootstrap(slots, args, {
    transport,
    watch: async () => {},
    systemctl(verb) {
      if (verb === "stop" && phase === "policy" && units.service) {
        assert.ok(readFileSync(join(root, "host-policy-bootstrap.json")));
        const result = spawnSync("curl", [
          "-fsS",
          "--unix-socket",
          `/proc/${pid}/cwd/manager.sock`,
          "-H",
          "Authorization: Bearer " + readFileSync(join(root, "token")),
          "--json",
          '{"mode":"automatic"}',
          "http://localhost/v1/policy",
        ]);
        assert.equal(result.status, 0, result.stderr.toString());
        assert.equal(JSON.parse(result.stdout).mode, "automatic");
      }
      if (verb === "stop") interrupt("intent");
      if (verb === "show") return units.service && pid ? pid : "0";
      transport(verb);
    },
    download: async () => ({ version, commit, source }),
    check: async (id, candidate, reconciling) => {
      let needsNotify;
      if (pid && pid !== "0")
        needsNotify = await controller(
          id,
          candidate,
          reconciling,
          (options) =>
            readControllerState({
              ...options,
              tokenFile: join(root, "token"),
              socketPath: `/proc/${pid}/cwd/manager.sock`,
            }),
          () => pid,
        );
      if (phase === "cold")
        throw new Error("Resolve the last application error");
      const selected = (await slots.verify(id)).envelope.version;
      assert.equal(
        await readFile(slotEntry, "utf8"),
        selected === version ? "target" : "previous",
      );
      assert.deepEqual(units, { socket: true, service: true });
      if (retry && selected === version) {
        // A previously committed target may have inherited automatic mode.
        await controller(
          id,
          candidate,
          reconciling,
          async () => ({
            installed: { version: "1.7.4" },
            policy: { mode: "automatic" },
            activeOperationId: null,
            persistenceError: null,
            lastError: null,
            updater: {
              running: { slotId: id },
              selectedSlotId: id,
              pending: false,
              candidateSlotId: null,
              status: "activating",
              bootstrap: true,
            },
          }),
          () => "42",
          async () => join(root, "slots", id),
        );
      }
      return needsNotify;
    },
    run: async (verb) => {
      if (verb === "recover") return slots.recover();
      interrupt("published");
      await slots.begin();
      interrupt("begin");
      transport("start");
      interrupt("startup");
      await slots.finish();
      if (["guard", "transient"].includes(phase)) {
        writeFileSync(live, JSON.stringify({ ...units, badGuard: phase }));
        interrupt(phase);
      }
      interrupt("finish");
    },
  });
if (phase === "cold") {
  await assert.rejects(activation(), /last application error/);
  await assert.rejects(readFile(join(root, "host-policy-bootstrap.json")), {
    code: "ENOENT",
  });
  assert.equal((await slots.state()).candidate, null);
} else if (phase === "future") {
  const original = await readFile(verified);
  await assert.rejects(
    activation(),
    /compatible with the installed host policy/,
  );
  assert.deepEqual(await readFile(verified), original);
  assert.equal(await readFile(slotEntry, "utf8"), "previous");
  assert.equal(await readFile(join(policy, "policy-version"), "utf8"), "2\n");
  assert.deepEqual(units, { socket: true, service: true });
} else await activation();
await held.release();
