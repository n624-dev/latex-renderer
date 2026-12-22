import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, realpath, rm, statfs } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  checkPolicyVersion,
  optionalStat,
  unsetEnvironment,
  verifyPolicyDirectory,
  hostPolicyJournal,
  hostToolDirectory,
  hostToolNames,
  withHostMutationPolicyLock,
} from "./host-mutation-boot.mjs";
import { isMainModule } from "./is-main-module.mjs";
import { downloadPublishedRelease } from "./managed-release.mjs";
import { managedRelease } from "./release-build-policy.mjs";
import {
  compareReleaseVersions,
  validReleaseVersion,
} from "./release-version.mjs";
import { controllerIdle, readControllerState } from "./updater-activation.mjs";

const root = "/opt/latex-renderer/updater";
const manager = "latex-renderer-update-manager.service";
const control = (...args) =>
  execFileSync("/usr/bin/systemctl", args, {
    timeout: args[0] === "show" ? 5_000 : 120_000,
    encoding: "utf8",
  });

export async function controller(
  slot,
  candidate,
  read = readControllerState,
  systemctl = control,
  cwd = (path) => realpath(path),
) {
  const mainPid = () =>
    systemctl("show", manager, "--property=MainPID", "--value").trim();
  const deadline = Date.now() + 60_000;
  do {
    try {
      const pid = mainPid();
      const state = await read({ full: true });
      const updater = state.updater;
      if (pid === "0" || pid !== mainPid()) {
        await delay(500);
        continue;
      }
      if (
        !/^[1-9]\d*$/.test(pid) ||
        (await cwd(`/proc/${pid}/cwd`)) !== join(root, "slots", slot) ||
        state.activeOperationId !== null ||
        state.persistenceError !== null ||
        state.lastError !== null ||
        updater?.running?.slotId !== slot ||
        updater.selectedSlotId !== slot ||
        updater.pending !== false ||
        updater.candidateSlotId !== candidate ||
        updater.status !== (candidate ? "activating" : "ready")
      )
        throw new Error(
          "Check the selected controller and finish any application operation first",
        );
      if (
        !managedRelease(state.installed.version) &&
        state.policy.mode !== "notify"
      )
        throw new Error(
          "Keep updates in Check and notify only until application cutover",
        );
      return;
    } catch (error) {
      if (error.code !== "UPDATER_CONTROLLER_UNAVAILABLE") throw error;
    }
    await delay(500);
  } while (Date.now() < deadline);
  throw new Error("Timed out waiting for the selected controller");
}

async function stageRelease(slots, version, download) {
  // Use the existing private staging and interrupted-stage collection contract.
  await slots.collect();
  const disk = await statfs(slots.root);
  if (disk.bavail * disk.bsize < 4 * 1024 ** 3)
    throw new Error("Updater bootstrap requires 4 GiB free");
  const stage = join(slots.root, `stage-${randomUUID()}`);
  await mkdir(stage, { mode: 0o700 });
  try {
    const release = await download(version, stage);
    const envelope = JSON.parse(
      await readFile(
        join(release.source, ".latex-renderer-updater.json"),
        "utf8",
      ),
    );
    if (
      release.version !== version ||
      envelope.version !== version ||
      envelope.commit !== release.commit ||
      !envelope.files?.["deploy/scripts/updater-slot-entry.mjs"]
    )
      throw new Error(
        "Expected the guarded Updater envelope from the signed release",
      );
    return await slots.stage(release.source, envelope);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

// Only the installed activation and recovery verbs use bootstrap-v1.
async function bootstrap(verb) {
  const path = join(root, "bootstrap-v1/updater-bootstrap.mjs");
  process.argv.splice(1, process.argv.length - 1, path, verb);
  await import(path);
}

// One boot hook and an independent transient job cover the same intent.
// Clear the journal first so even a final interrupted cleanup is a no-op.
async function supervise(slots, systemctl, transport, install) {
  const system = "/etc/systemd/system";
  const provider = "latex-renderer-host-mutation.service";
  const hooks = [provider, "multi-user.target"].map((unit) =>
    join(system, unit + ".d/50-updater-bootstrap.conf"),
  );
  const sync = async (path) => {
    const parent = await open(path, "r");
    try {
      await parent.sync();
    } finally {
      await parent.close();
    }
  };
  await verifyPolicyDirectory(system);
  if (install) {
    const hook = await transport.arm(slots, hooks, unsetEnvironment);
    for (const path of hooks) {
      await mkdir(dirname(path), { recursive: true, mode: 0o755 });
      await verifyPolicyDirectory(dirname(path));
      await slots.atomic(
        path,
        path === hooks[0] ? hook : `[Unit]\nWants=${provider}\n`,
      );
    }
    await sync(system);
  } else {
    for (const path of hooks.reverse()) {
      if (!(await optionalStat(path))) continue;
      await verifyPolicyDirectory(dirname(path));
      await rm(path);
      await sync(dirname(path));
    }
    await rm(join(slots.root, "bootstrap-recovery"), {
      recursive: true,
      force: true,
    });
  }
  systemctl("daemon-reload");
}

async function policy(action) {
  return withHostMutationPolicyLock(async () => {
    await checkPolicyVersion();
    const journal = await hostPolicyJournal();
    if (journal.owner && !journal.activation)
      throw new Error("Finish host policy installation first");
    return action(journal);
  });
}

const adapters = ["slot-entry", "activation", "transport"];
const adapterPath = (name) =>
  join(hostToolDirectory, "latex-renderer-updater-" + name + ".mjs");
async function publish(journal, slot) {
  const source = async (name) => {
    const file = "deploy/scripts/" + name + ".mjs";
    const expected = slot.envelope.files[file];
    if (!expected) throw new Error("Incomplete Updater host policy");
    const bytes = await readFile(join(slot.root, file));
    if (createHash("sha256").update(bytes).digest("hex") !== expected.sha256)
      throw new Error("Updater host policy changed during preparation");
    return bytes;
  };
  // packageUpdaterTools emits a single JSON literal. Read it as data.
  const bundle = await source("host-tools");
  const match = /^export default (.+);\n$/.exec(bundle.toString("utf8"));
  if (!match) throw new Error("Expected the packaged Updater host tools");
  const tools = JSON.parse(match[1]);
  for (const name of adapters)
    await journal.publish(adapterPath(name), await source("updater-" + name));
  for (const name of hostToolNames) {
    if (typeof tools[name] !== "string" || !tools[name])
      throw new Error("Incomplete Updater host tool bundle");
    await journal.publish(join(hostToolDirectory, name), tools[name], 0o755);
  }
}

export async function runBootstrap(
  slots,
  [verb, requested],
  {
    download = downloadPublishedRelease,
    check = controller,
    run = bootstrap,
    systemctl = control,
    prepare = policy,
    watch = supervise,
    transport = globalThis[Symbol.for("latex-renderer.transport")],
  } = {},
) {
  const transaction = await prepare((journal) => journal.activation);
  const state = await slots.state();
  const previous = state.pending?.from ?? state.current;
  const { envelope } = await slots.verify(previous);
  const boot = verb === "bootstrap-boot";
  const resume = boot || verb === "bootstrap-resume";
  const cleanup = () => watch(slots, systemctl, transport, false);
  if (!transaction && resume) {
    if (!boot) await cleanup();
    return previous;
  }
  if (!transaction && state.pending && verb !== "recover")
    throw new Error(
      "Run sudo /usr/bin/n624-latex server updater-bootstrap recover first",
    );
  const mainPid = () =>
    systemctl("show", manager, "--property=MainPID", "--value").trim();
  const stop = async (pendingSlot) => {
    const pid = mainPid();
    // A managed target starts after slots.begin(). Its POST gate takes
    // admission and checks the pending journal before allowing mutations.
    const pending =
      pendingSlot &&
      /^[1-9]\d*$/.test(pid) &&
      managedRelease((await slots.verify(pendingSlot)).envelope.version) &&
      (await realpath(`/proc/${pid}/cwd`)) ===
        join(slots.root, "slots", pendingSlot);
    if (
      pid !== "0" &&
      (!/^[1-9]\d*$/.test(pid) ||
        (!pending && !controllerIdle(await readControllerState())) ||
        pid !== mainPid())
    )
      throw new Error("Finish the current application operation first");
    try {
      systemctl("stop", manager);
    } catch (error) {
      if (!pending || mainPid() !== pid) throw error;
      systemctl("kill", "--signal=KILL", manager);
      systemctl("stop", manager);
    }
  };
  const ready = async () => {
    const selected = await slots.state();
    if (selected.pending)
      throw new Error(
        "Run sudo /usr/bin/n624-latex server updater-bootstrap recover first",
      );
    await slots.verify(selected.current);
    systemctl("start", manager);
    await check(selected.current, selected.candidate);
    return selected;
  };
  // A finished selection is the frozen bootstrap's durable health decision.
  // Until then, recover the previous slot and the entire guarded image.
  const reconcile = async (intent) => {
    if (transport) transport.compact = intent.compact;
    const current = await slots.state();
    const switched = current.current !== intent.previous;
    if (
      (switched &&
        (current.current !== intent.target ||
          current.previous !== intent.previous ||
          current.candidate)) ||
      (current.pending &&
        (!switched || current.pending.from !== intent.previous)) ||
      (current.candidate && current.candidate !== intent.target)
    )
      throw new Error("Check the recorded Updater selection");
    const activated = switched && !current.pending;
    if (!activated) {
      if (current.pending) {
        if (!boot) await stop(current.current);
        await run("recover");
      }
      await prepare((journal) => journal.restore({ retain: true }));
    }
    if (boot) return;
    if (transport?.compact && !transport.listening()) await stop();
    const selected = await ready();
    if (!activated && selected.candidate === intent.target)
      await slots.nominate(intent.previous);
    await prepare((journal) =>
      activated ? journal.commit() : journal.restore(),
    );
    await cleanup();
    return selected;
  };
  if (transaction) {
    const selected = await reconcile(transaction);
    if (resume || verb === "recover") return selected?.current ?? previous;
    throw new Error("Updater restored. Retry the requested upgrade");
  }
  let target = previous;
  if (!state.pending) {
    await ready();
    if (state.candidate) {
      const nominated = (await slots.verify(state.candidate)).envelope.version;
      if (verb === "recover" || requested.replace(/^v/, "") !== nominated)
        throw new Error(
          `Updater v${nominated} is nominated. When the download is available, retry sudo /usr/bin/n624-latex server updater-bootstrap upgrade ${nominated}`,
        );
    }
    if (verb === "recover" && (!transport?.compact || transport.listening()))
      return previous;
    if (verb === "upgrade") {
      const version = validReleaseVersion(requested.replace(/^v/, ""));
      if (
        !managedRelease(version) ||
        compareReleaseVersions(version, envelope.version) < 0
      )
        throw new Error("Select a current or newer guarded Updater version");
      target = await stageRelease(slots, version, download);
      if (state.candidate && state.candidate !== target)
        throw new Error("Release differs from the nominated Updater");
      if (target === state.current) {
        await ready();
        if (!transport?.compact || transport.listening()) return target;
      }
    }
  }
  const switching = target !== previous;
  if (switching) await ready();
  const intent = {
    previous,
    target: state.pending ? state.current : target,
    compact: transport?.compact ?? false,
  };
  await prepare(async (journal) => {
    await journal.begin("bootstrap", [], intent, () =>
      watch(slots, systemctl, transport, true),
    );
  });
  if (state.pending) return (await reconcile(intent)).current;
  let selected;
  try {
    systemctl("stop", manager);
    if (switching) {
      const slot = await slots.verify(target);
      await prepare((journal) => publish(journal, slot));
      await slots.nominate(target);
    }
    if (transport) transport.activating = switching;
    if (switching) await run("activate");
  } finally {
    if (transport) transport.activating = false;
    selected = await reconcile(intent);
  }
  if (!selected || selected.candidate || selected.current !== target)
    throw new Error(
      "Finish Updater activation before applying the application",
    );
  return target;
}

if (isMainModule(import.meta.url)) {
  if (
    process.getuid() !== 0 ||
    !globalThis[Symbol.for("latex-renderer.admission")]
  )
    throw new Error("Use sudo /usr/bin/n624-latex server updater-bootstrap");
  const { UpdaterSlots } = await import(
    join(root, "bootstrap-v1/updater-slots.mjs")
  );
  const args = process.argv.slice(2);
  const target = await runBootstrap(new UpdaterSlots(root, 0), args);
  if (args[0] !== "bootstrap-boot")
    console.log(`Verified ready Updater slot ${target}`);
}
