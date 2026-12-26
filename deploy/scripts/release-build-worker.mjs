import { serverDirectory } from "./release-build-policy.mjs";
import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { buildFileDigest } from "./release-build-digest.mjs";
import { updateBuildEnvironment } from "./update-build-environment.mjs";

const [archive, version, expectedDigest] = process.argv.slice(2);
const state = process.env.STATE_DIRECTORY;
if (process.getuid() === 0 || !state || process.argv.length !== 5)
  throw new Error("Isolated release build requires its service workspace");
const archiveSha256 = await buildFileDigest(archive);
if (archiveSha256 !== expectedDigest)
  throw new Error("Build archive digest differs");

const extracted = join(state, "extracted");
const source = join(extracted, serverDirectory(version));
const buildSource = join(state, "build");
for (const path of [extracted, buildSource]) await mkdir(path, { mode: 0o700 });
const run = (command, args, options = {}) => {
  execFileSync(command, args, { stdio: "inherit", ...options });
};
run("/usr/bin/bsdtar", ["-xf", archive, "--no-same-owner", "-C", extracted]);
run("/usr/bin/rsync", ["-a", "--chmod=D700", `${source}/`, `${buildSource}/`]);

const { packageManager } = JSON.parse(
  await readFile(join(source, "package.json"), "utf8"),
);
if (!/^pnpm@\d+\.\d+\.\d+$/.test(packageManager))
  throw new Error("Invalid build package manager");
const tooling = join(state, "tooling");
const pnpmBin = join(tooling, "bin");
const credentials = process.env.CREDENTIALS_DIRECTORY;
const credential = (name, read) =>
  read(join(credentials, name)).catch((error) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
const proxy =
  credentials &&
  (await credential("build-proxy.json", (path) => readFile(path, "utf8")));
const ca =
  credentials &&
  (await credential("build-extra-ca.pem", async (path) => {
    await access(path, constants.R_OK);
    return path;
  }));
const env = {
  ...(proxy ? JSON.parse(proxy) : {}),
  ...(ca ? { NODE_EXTRA_CA_CERTS: ca } : {}),
  PATH: `${dirname(process.execPath)}:${pnpmBin}:/usr/bin:/bin`,
  HOME: join(tooling, "home"),
  COREPACK_HOME: join(tooling, "corepack"),
  PNPM_HOME: pnpmBin,
  PNPM_CONFIG_STORE_DIR: join(tooling, "store"),
  PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN: "error",
  PNPM_CONFIG_FROZEN_LOCKFILE: "true",
  TMPDIR: join(tooling, "tmp"),
  CI: "true",
};
for (const path of [
  pnpmBin,
  env.HOME,
  env.COREPACK_HOME,
  env.PNPM_CONFIG_STORE_DIR,
  env.TMPDIR,
])
  await mkdir(path, { recursive: true, mode: 0o700 });
const cwd = buildSource;
const corepack = process.env.LATEX_RENDERER_COREPACK;
if (!corepack?.startsWith("/"))
  throw new Error("Expected the selected Corepack entry");
run(
  process.execPath,
  [corepack, "enable", "--install-directory", pnpmBin, "pnpm"],
  { cwd, env },
);
let actualVersion;
// The first call downloads pnpm, and Corepack does not retry a download.
for (let attempt = 1; actualVersion === undefined; attempt += 1) {
  try {
    actualVersion = execFileSync(join(pnpmBin, "pnpm"), ["--version"], {
      cwd,
      env,
      encoding: "utf8",
    }).trim();
  } catch (error) {
    if (attempt === 3) throw error;
    console.error(
      `Preparing pnpm failed; trying again (attempt ${attempt + 1}/3)`,
    );
    await delay(attempt * 5_000);
  }
}
if (actualVersion !== packageManager.slice(5))
  throw new Error("Build pnpm version differs from the release");
for (const command of ["install", "build:production-services", "build:client"])
  run(
    process.execPath,
    [
      corepack,
      packageManager,
      "--dir",
      cwd,
      command,
      ...(command === "install"
        ? ["--frozen-lockfile", "--store-dir", env.PNPM_CONFIG_STORE_DIR]
        : []),
    ],
    {
      cwd,
      env: updateBuildEnvironment(env, command),
    },
  );
run(process.execPath, [join(cwd, "apps/public-web/build.mjs")], {
  cwd,
  env,
});
