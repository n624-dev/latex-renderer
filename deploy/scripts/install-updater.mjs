import { readFile, lstat, mkdir, realpath, readlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { UpdaterSlots } from "./updater-slots.mjs";
import {
  installedUpdaterEnvelope,
  installHostMutationPolicy,
} from "./host-mutation-policy.mjs";

const rollback =
  process.argv.length === 3 && process.argv[2] === "--application-rollback";
if (process.getuid() !== 0 || (process.argv.length !== 2 && !rollback))
  throw new Error("Run the verified release's install-updater.mjs as root");
const source = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const slots = new UpdaterSlots("/opt/latex-renderer/updater", 0);

if (rollback) {
  const state = await slots.state();
  if (state.pending || (await slots.verify(state.current)).root !== source)
    throw new Error(
      "Application rollback requires the active Updater installer",
    );
  await installHostMutationPolicy(source);
  // A failed deployment may already have nominated an Updater.
  await slots.nominate(state.current);
} else await prepareUpdater();

async function prepareUpdater() {
  await slots.initialize();
  const envelope = JSON.parse(
    await readFile(join(source, ".latex-renderer-updater.json"), "utf8"),
  );
  const id = await slots.stage(source, envelope);

  // Capture the known, installed old controller before changing any service path.
  // It stays runnable even after application release pruning or a failed cutover.
  try {
    await slots.state();
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    try {
      const target = await readlink("/opt/latex-renderer/current");
      const old = resolve("/opt/latex-renderer", target);
      if (
        !/^\/opt\/latex-renderer\/releases\/[A-Za-z0-9._-]+$/.test(old) ||
        (await realpath(old)) !== old
      )
        throw new Error("Invalid legacy application release path", {
          cause: error,
        });
      const manifest = JSON.parse(
        await readFile(join(old, ".latex-renderer-release.json"), "utf8"),
      );
      await slots.nominate(
        await slots.stage(old, await installedUpdaterEnvelope(old, manifest)),
      );
    } catch (legacyError) {
      if (legacyError.code !== "ENOENT") throw legacyError;
      // First install (not a migration). No prior controller exists to recover.
      try {
        await lstat("/opt/latex-renderer/current");
        throw new Error(
          "Existing application lacks verified migration metadata",
          { cause: legacyError },
        );
      } catch (missing) {
        if (missing.code !== "ENOENT") throw missing;
      }
      await slots.nominate(id);
    }
  }

  const bootstrap = await installHostMutationPolicy(source, {
    direct: process.env.LATEX_RENDERER_DIRECT_MUTATION_LOCK === "true",
  });
  // Syntax check all entry points before service configuration is changed.
  for (const script of ["updater-entry.mjs", "updater-bootstrap.mjs"])
    execFileSync("/usr/local/bin/node", ["--check", join(bootstrap, script)]);
  // This gate can evolve without rewriting the immutable bootstrap protocol.
  // The old controller must also use it when applying this release for the first
  // time, so install it outside the selected slot, from the sealed release.
  const gate = "updater-activation.mjs";
  const gateInput = join(source, "deploy/scripts", gate);
  const gateInfo = await lstat(gateInput);
  if (!gateInfo.isFile() || gateInfo.uid !== 0 || gateInfo.mode & 0o022)
    throw new Error("Unsealed Updater activation gate");
  execFileSync("/usr/local/bin/node", ["--check", gateInput]);
  const gateDirectory = "/usr/local/libexec";
  await mkdir(gateDirectory, { recursive: true, mode: 0o755 });
  const gateDirectoryInfo = await lstat(gateDirectory);
  if (
    !gateDirectoryInfo.isDirectory() ||
    gateDirectoryInfo.uid !== 0 ||
    gateDirectoryInfo.mode & 0o022 ||
    (await realpath(gateDirectory)) !== gateDirectory
  )
    throw new Error("Unsafe Updater activation directory");
  await slots.atomic(
    join(gateDirectory, "latex-renderer-updater-activation.mjs"),
    await readFile(gateInput),
  );
  // Evolving transport adapters remain outside application releases and slots.
  // They verify the selected slot through bootstrap-v1 and can start either a
  // historical plain controller or a controller accepting the inherited socket.
  for (const [name, target] of [
    ["updater-controller-entry.mjs", "latex-renderer-updater-controller.mjs"],
    ["updater-transport.mjs", "latex-renderer-updater-transport.mjs"],
  ]) {
    const path = join(source, "deploy/scripts", name),
      info = await lstat(path);
    if (
      !info.isFile() ||
      info.uid !== 0 ||
      info.mode & 0o022 ||
      info.nlink !== 1
    )
      throw new Error("Unsealed Updater transport adapter");
    execFileSync("/usr/local/bin/node", ["--check", path]);
    await slots.atomic(join(gateDirectory, target), await readFile(path));
  }
  await slots.nominate(id);
  await slots.collect();
  console.log(`Prepared independent Updater ${envelope.version}`);
}
