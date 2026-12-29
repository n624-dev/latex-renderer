import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  open,
  readFile,
  readdir,
  realpath,
  rm,
  statfs,
} from "node:fs/promises";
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
import {
  HOST_MUTATION_DIRECTORY,
  HOST_SOCKET_DIRECTORY,
  openHostMutationLockForPath,
  readMutationIdentity,
  sameInode,
} from "./mutation-lock.mjs";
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

function requireNotify(policy) {
  if (policy.mode !== "notify")
    throw new Error(
      "Keep updates in Check and notify only until application cutover",
    );
}

export async function controller(
  slot,
  candidate,
  reconciling = false,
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
        updater?.running?.slotId !== slot ||
        updater.selectedSlotId !== slot ||
        updater.pending !== false ||
        updater.candidateSlotId !== candidate ||
        updater.status !==
          (candidate || (reconciling && updater.bootstrap)
            ? "activating"
            : "ready") ||
        (state.lastError !== null &&
          (!reconciling ||
            state.lastOperationOutcome !== "failed" ||
            typeof state.lastError !== "string" ||
            !globalThis[Symbol.for("latex-renderer.transport")]?.checkFailure(
              state.lastOperationId,
              state.lastError,
            )))
      )
        throw new Error(
          "Check the selected controller and finish any application operation first",
        );
      const needsNotify =
        !reconciling && !managedRelease(state.installed.version);
      if (needsNotify) requireNotify(state.policy);
      return needsNotify;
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
async function supervise(slots, systemctl, transport, action) {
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
  const uuid =
    "[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}";
  if (action === "collect") {
    const host = new RegExp("^\\.host-" + uuid + "$");
    const dropIn = new RegExp(
      "^50-updater-bootstrap\\.conf\\." + uuid + "\\.tmp$",
    );
    for (const directory of [
      slots.root,
      hostToolDirectory,
      ...hooks.map(dirname),
    ]) {
      if (!(await optionalStat(directory))) continue;
      await verifyPolicyDirectory(directory);
      const pattern = directory.startsWith(system + "/") ? dropIn : host;
      for (const name of await readdir(directory)) {
        if (!pattern.test(name)) continue;
        const path = join(directory, name);
        const info = await optionalStat(path);
        if (info?.isFile() && info.uid === 0n && info.nlink === 1n)
          await rm(path);
      }
    }
    return;
  }
  if (action === "install") {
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
    let reload = false;
    for (const path of hooks.reverse()) {
      const hook = await optionalStat(path);
      if (!hook) continue;
      if (!hook.isFile() || hook.uid !== 0n || hook.nlink !== 1n)
        throw new Error("Check the Updater boot hook");
      reload = true;
      await verifyPolicyDirectory(dirname(path));
      await rm(path);
      await sync(dirname(path));
    }
    const retained = join(slots.root, "bootstrap-recovery");
    if (await optionalStat(retained)) {
      await verifyPolicyDirectory(retained);
      const module = new RegExp(
        "^(?:[\\w-]+\\.mjs|privileged-runtime\\.py|prepare-legacy-upgrade\\.py)(?:\\." +
          uuid +
          "\\.tmp)?$",
      );
      for (const name of await readdir(retained)) {
        const info = await optionalStat(join(retained, name));
        if (
          !module.test(name) ||
          !info?.isFile() ||
          info.uid !== 0n ||
          info.nlink !== 1n
        )
          throw new Error("Check the retained Updater files");
      }
      await rm(retained, { recursive: true });
      reload = true;
    }
    if (!reload) return;
  }
  systemctl("daemon-reload");
}

// The admission map identifies an inherited description by inode. Verify
// that description still holds the exclusive flock, without taking a second
// lock. This also covers a new package entry launched by an older guard.
async function requireBootstrapAdmission() {
  const handle = await openHostMutationLockForPath(HOST_MUTATION_DIRECTORY, 0);
  try {
    const fd = globalThis[Symbol.for("latex-renderer.admission")]?.(handle.fd);
    const held =
      Number.isSafeInteger(fd) &&
      fd >= 3 &&
      (await readMutationIdentity("self", fd));
    const compat = await optionalStat(
      join(HOST_SOCKET_DIRECTORY, "mutation.lock"),
    );
    if (
      !held ||
      !compat ||
      !sameInode(held, compat) ||
      !sameInode(held, await handle.stat({ bigint: true }))
    )
      throw new Error("Missing shared Updater mutation lock");
    const { installationJournal } = await import("./server-install-files.mjs");
    await installationJournal.checkSetupJournals();
  } finally {
    await handle.close();
  }
}

async function policy(action) {
  // Includes collection, arming, first publication and both replay images.
  await requireBootstrapAdmission();
  return withHostMutationPolicyLock(async () => {
    await checkPolicyVersion();
    const journal = await hostPolicyJournal();
    if (journal.owner && !journal.activation)
      throw new Error("Finish host policy installation first");
    // Provisioning may have waited behind another publisher.
    await requireBootstrapAdmission();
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
  const transaction = await prepare(async (journal) => {
    if (verb === "upgrade" || verb === "recover") {
      await watch(slots, systemctl, transport, "collect");
      if (!journal.activation)
        await watch(slots, systemctl, transport, "remove");
    }
    return journal.activation;
  });
  const state = await slots.state();
  const previous = state.pending?.from ?? state.current;
  const { envelope } = await slots.verify(previous);
  const boot = verb === "bootstrap-boot";
  const resume = boot || verb === "bootstrap-resume";
  const cleanup = () => watch(slots, systemctl, transport, "remove");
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
    if (pid !== "0" && !pendingSlot) {
      const selected = await slots.state();
      await check(selected.current, selected.candidate, true);
    }
    if (
      pid !== "0" &&
      (!/^[1-9]\d*$/.test(pid) ||
        (pendingSlot &&
          !pending &&
          !controllerIdle(await readControllerState())) ||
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
  const ready = async (recovering = false) => {
    const selected = await slots.state();
    if (selected.pending)
      throw new Error(
        "Run sudo /usr/bin/n624-latex server updater-bootstrap recover first",
      );
    await slots.verify(selected.current);
    systemctl("start", manager);
    const needsNotify = await check(
      selected.current,
      selected.candidate,
      recovering,
    );
    return { ...selected, needsNotify };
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
    // At boot, verify both provider commands before keeping a finished
    // selection. Re-enter frozen rollback while the undo image is retained.
    if (boot && switched && !current.pending) {
      await slots.verify(intent.previous);
      // Keep the normal command timeout. Allow one short retry within
      // the five-minute boot deadline only if the guard failed to execute.
      for (const timeout of [60_000, 15_000]) {
        try {
          transport.provision(timeout);
          break;
        } catch (error) {
          if (timeout === 60_000 && error.status == null && error.code)
            continue;
          console.error(
            "Restoring the previous Updater for boot",
            error.message,
          );
          current.pending = { from: intent.previous, previous: null };
          await slots.save(current);
          break;
        }
      }
    }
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
    const selected = await ready(true);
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
  const needsNotify = switching && (await ready()).needsNotify;
  const intent = {
    previous,
    target: state.pending ? state.current : target,
    compact: transport?.compact ?? false,
  };
  await prepare(async (journal) => {
    await journal.begin("bootstrap", [], intent, () =>
      watch(slots, systemctl, transport, "install"),
    );
  });
  if (state.pending) return (await reconcile(intent)).current;
  let selected;
  try {
    systemctl("stop", manager);
    if (switching) {
      // Historical controllers can still accept policy writes until stopped.
      if (needsNotify) requireNotify(transport.readPolicy());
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
