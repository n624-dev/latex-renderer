import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, rm, statfs } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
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
import { readControllerState } from "./updater-activation.mjs";

const root = "/opt/latex-renderer/updater";
const manager = "latex-renderer-update-manager.service";
const control = (...args) =>
  execFileSync("/usr/bin/systemctl", args, {
    timeout: 120_000,
    encoding: "utf8",
  });

async function controller(slot, candidate) {
  const mainPid = () =>
    control("show", manager, "--property=MainPID", "--value").trim();
  const deadline = Date.now() + 60_000;
  do {
    try {
      const pid = mainPid();
      const state = await readControllerState({ full: true });
      const updater = state.updater;
      if (
        !/^[1-9]\d*$/.test(pid) ||
        pid !== mainPid() ||
        (await realpath(`/proc/${pid}/cwd`)) !== join(root, "slots", slot) ||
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

// The package guard already owns mutation and helper admission. Publish the
// verified slot's policy before starting its controller, under provision.lock.
export async function prepareBootstrapPolicy(slot) {
  await withHostMutationPolicyLock(async () => {
    const journal = await hostPolicyJournal();
    if (journal.owner === "bootstrap") await journal.restore();
    if (journal.owner) throw new Error("Finish host policy installation first");
    if (!slot) return;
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
    await journal.begin("bootstrap", []);
    try {
      for (const name of ["slot-entry", "activation", "transport"])
        await journal.publish(join(hostToolDirectory, "latex-renderer-updater-" + name + ".mjs"),
          await source("updater-" + name));
      for (const name of hostToolNames) {
        if (typeof tools[name] !== "string" || !tools[name])
          throw new Error("Incomplete Updater host tool bundle");
        await journal.publish(join(hostToolDirectory, name), tools[name], 0o755);
      }
      await journal.commit();
    } catch (error) {
      await journal.restore();
      throw error;
    }
  });
}

export async function runBootstrap(
  slots,
  [verb, requested],
  {
    download = downloadPublishedRelease,
    check = controller,
    run = bootstrap,
    systemctl = control,
    prepare = prepareBootstrapPolicy,
  } = {},
) {
  const state = await slots.state();
  const previous = state.pending?.from ?? state.current;
  const { envelope } = await slots.verify(previous);
  if (state.pending && verb !== "recover")
    throw new Error(
      "Run sudo /usr/bin/n624-latex server updater-bootstrap recover first",
    );
  await prepare();
  const ready = async () => {
    const selected = await slots.state();
    if (selected.pending)
      throw new Error("Run sudo /usr/bin/n624-latex server updater-bootstrap recover first");
    await slots.verify(selected.current);
    systemctl("start", manager);
    await check(selected.current, selected.candidate);
    return selected;
  };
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
    if (verb === "recover") return previous;
    const version = validReleaseVersion(requested.replace(/^v/, ""));
    if (
      !managedRelease(version) ||
      compareReleaseVersions(version, envelope.version) < 0
    )
      throw new Error("Select a current or newer guarded Updater version");
    target = await stageRelease(slots, version, download);
    if (state.candidate && state.candidate !== target)
      throw new Error("Release differs from the nominated Updater");
    if (target === state.current) return target;
    await check(state.current, state.candidate);
    await slots.nominate(target);
  }
  let selected;
  try {
    systemctl("stop", manager);
    if (!state.pending) await prepare(await slots.verify(target));
    await run(state.pending ? "recover" : "activate");
  } finally {
    // Never start an uncommitted selection if restoration itself failed.
    if (!(await slots.state()).pending) selected = await ready();
  }
  if (!selected || selected.candidate || selected.current !== target)
    throw new Error("Finish Updater activation before applying the application");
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
  const target = await runBootstrap(
    new UpdaterSlots(root, 0),
    process.argv.slice(2),
  );
  console.log(`Verified ready Updater slot ${target}`);
}
