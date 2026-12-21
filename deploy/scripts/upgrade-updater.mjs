import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, rm, statfs } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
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

export async function runBootstrap(
  slots,
  [verb, requested],
  {
    download = downloadPublishedRelease,
    check = controller,
    run = bootstrap,
    systemctl = control,
  } = {},
) {
  const state = await slots.state();
  const { envelope } = await slots.verify(state.pending?.from ?? state.current);
  let target;
  if (verb === "recover") {
    target = state.pending?.from ?? state.current;
    if (state.pending) {
      systemctl("stop", manager);
      await run("recover");
    }
  } else {
    if (state.pending)
      throw new Error(
        "Run sudo /usr/bin/n624-latex server updater-bootstrap recover first",
      );
    const version = validReleaseVersion(requested.replace(/^v/, ""));
    if (
      !managedRelease(version) ||
      compareReleaseVersions(version, envelope.version) < 0
    )
      throw new Error("Select a current or newer guarded Updater version");
    target = await stageRelease(slots, version, download);
    if (state.candidate && state.candidate !== target)
      throw new Error("Finish the nominated Updater activation first");
    // A retry may find a stopped service or an already nominated target.
    systemctl("start", manager);
    await check(state.current, state.candidate);
    if (target !== state.current) {
      await slots.nominate(target);
      await run("activate");
    }
  }
  systemctl("start", manager);
  const selected = await slots.state();
  if (selected.pending || selected.candidate || selected.current !== target)
    throw new Error(
      "Finish Updater activation before applying the application",
    );
  await slots.verify(target);
  await check(target, null);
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
