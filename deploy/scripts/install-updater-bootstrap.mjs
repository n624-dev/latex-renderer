import { createHash } from "node:crypto";
import { chmod, lstat, mkdir, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";

// Accept only known predecessors for the bootstrap modules we migrate.
// Install dependencies before their callers so an interrupted install can resume.
const legacy = {
  "updater-slots.mjs": [
    "e6979d10198681618354355465274e9a41aedd28bd2becca09161b63716075f0",
  ],
  "published-release.mjs": [
    "bd9d66c658aa5cd7176baecba1d9fb8679892713d2107c025d14d99de7bcf259",
  ],
  "updater-bootstrap.mjs": [
    "42fd0585b0f066fb607e0785fc739776464d0accad74a3ab2a819f264f5d9579",
  ],
  "mutation-lock.mjs": [
    "dda8eda107ba077524f1532cf3c087207faaacc2ef2cc19e3b44f3b90e67fa54",
    "cf9ee94ff3847f6b01c985cb50fb64ac7437b46b57cbde9df8bcf14b084af7bd",
    "1376510c771ec79d3abd93d21c28c8099417b64a8a67bf426af5ee0031afac8e",
    "5510f7ddbab0eb865dbe329ccd494b1b2d85f73440dad6676e894325bdfde791",
    "25c57cfa8eb31cbdb6c55dd93f475dff753bb28cd8f169fa0bee1feaa1a5f515",
    "baf792a172fdd2e7cc8af330167ccfa8aad9413a13fe45d217f91e4ae40c1883",
    "22316f48ecbcecd49f05e84a99988912904b814f62b4e5257801a23bdd2dff26",
    "eabd55b84a36f1444d782ade4978ddb7293f14691d032d2800e2c1bb3c1b5c68",
  ],
};

export async function installUpdaterBootstrap(source, slots, prepareHost) {
  const bootstrap = join(slots.root, "bootstrap-v1");
  await mkdir(bootstrap, { mode: 0o755 }).catch((error) => {
    if (error.code !== "EEXIST") throw error;
  });
  const info = await lstat(bootstrap);
  if (
    !info.isDirectory() ||
    info.uid !== slots.uid ||
    info.mode & 0o022 ||
    (await realpath(bootstrap)) !== bootstrap
  )
    throw new Error("Unsafe bootstrap directory");
  await chmod(bootstrap, 0o755);

  const updates = [];
  for (const name of [
    "updater-entry.mjs",
    "release-attestation.mjs",
    "release-version.mjs",
    "release-archive.mjs",
    "updater-slots.mjs",
    "published-release.mjs",
    "updater-bootstrap.mjs",
    "mutation-lock.mjs",
  ]) {
    const input = join(source, "deploy/scripts", name);
    const output = join(bootstrap, name);
    const inputInfo = await lstat(input);
    if (
      !inputInfo.isFile() ||
      inputInfo.uid !== slots.uid ||
      inputInfo.mode & 0o022
    )
      throw new Error("Unsealed bootstrap source");
    const data = await readFile(input);
    const outputInfo = await lstat(output).catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    if (outputInfo) {
      if (
        !outputInfo.isFile() ||
        outputInfo.uid !== slots.uid ||
        outputInfo.mode & 0o022 ||
        outputInfo.nlink !== 1 ||
        outputInfo.size > 1024 * 1024
      )
        throw new Error("Unsafe installed bootstrap module");
      const installed = await readFile(output);
      if (data.equals(installed)) continue;
      if (
        !Object.hasOwn(legacy, name) ||
        !legacy[name].includes(
          createHash("sha256").update(installed).digest("hex"),
        )
      )
        throw new Error(
          "Installed bootstrap v1 differs; explicit bootstrap migration required",
        );
    }
    updates.push({ output, data });
  }

  // Keep already-running holders on their existing inode before the verified
  // accessor is installed. Even a retry with no module changes checks policy.
  await prepareHost();
  for (const { output, data } of updates) await slots.atomic(output, data);
  return bootstrap;
}
