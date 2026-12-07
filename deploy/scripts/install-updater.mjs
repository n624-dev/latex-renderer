import {
  chmod,
  readFile,
  lstat,
  mkdir,
  realpath,
  readlink,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { UpdaterSlots } from "./updater-slots.mjs";
import { installedUpdaterEnvelope } from "./installed-updater-envelope.mjs";

if (process.getuid() !== 0 || process.argv.length !== 2)
  throw new Error(
    "Run the verified release's install-updater.mjs as root, without arguments",
  );
const source = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const slots = new UpdaterSlots("/opt/latex-renderer/updater", 0);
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

// A frozen bootstrap implementation is installed once, never loaded from the
// mutable application pointer. Changing this implementation requires an explicit
// bootstrap protocol migration, not an accidental application overlay.
const bootstrap = join(slots.root, "bootstrap-v1");
await mkdir(bootstrap, { mode: 0o755 }).catch((e) => {
  if (e.code !== "EEXIST") throw e;
});
if ((await realpath(bootstrap)) !== bootstrap)
  throw new Error("Unsafe bootstrap directory");
const info = await lstat(bootstrap);
if (!info.isDirectory() || info.uid !== 0 || info.mode & 0o022)
  throw new Error("Unsafe bootstrap directory");
await chmod(bootstrap, 0o755);
// This published bootstrap used the same slot and entry contracts. Update
// its dependencies first so an interrupted install still starts either entry.
const earlyBootstrap = {
  "updater-slots.mjs":
    "e6979d10198681618354355465274e9a41aedd28bd2becca09161b63716075f0",
  "mutation-lock.mjs":
    "1376510c771ec79d3abd93d21c28c8099417b64a8a67bf426af5ee0031afac8e",
  "updater-bootstrap.mjs":
    "42fd0585b0f066fb607e0785fc739776464d0accad74a3ab2a819f264f5d9579",
};
const bootstrapWrites = [];
for (const name of [
  "updater-slots.mjs",
  "mutation-lock.mjs",
  "updater-bootstrap.mjs",
  "updater-entry.mjs",
  "published-release.mjs",
  "release-attestation.mjs",
  "release-version.mjs",
  "release-archive.mjs",
]) {
  const input = join(source, "deploy/scripts", name),
    output = join(bootstrap, name);
  const inputInfo = await lstat(input);
  if (!inputInfo.isFile() || inputInfo.uid !== 0 || inputInfo.mode & 0o022)
    throw new Error("Unsealed bootstrap source");
  const data = await readFile(input);
  try {
    const outputInfo = await lstat(output);
    if (!outputInfo.isFile() || outputInfo.uid !== 0 || outputInfo.mode & 0o022)
      throw new Error(
        "Installed bootstrap v1 differs; explicit bootstrap migration required",
      );
    const installed = await readFile(output);
    if (!data.equals(installed)) {
      if (
        earlyBootstrap[name] !==
        createHash("sha256").update(installed).digest("hex")
      )
        throw new Error(
          "Installed bootstrap v1 differs; explicit bootstrap migration required",
        );
      bootstrapWrites.push([output, data]);
    }
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    bootstrapWrites.push([output, data]);
  }
}
for (const [output, data] of bootstrapWrites) await slots.atomic(output, data);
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
  if (!info.isFile() || info.uid !== 0 || info.mode & 0o022 || info.nlink !== 1)
    throw new Error("Unsealed Updater transport adapter");
  execFileSync("/usr/local/bin/node", ["--check", path]);
  await slots.atomic(join(gateDirectory, target), await readFile(path));
}
await slots.nominate(id);
await slots.collect();
console.log(`Prepared independent Updater ${envelope.version}`);
