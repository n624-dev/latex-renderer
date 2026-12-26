// Called after the empty GitHub-hosted runner checks. Node comes from the
// workflow's pinned setup-node step. Corepack uses the APT archive integrity.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmod,
  chown,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";

const libexec = "/usr/local/libexec";
const corepack = join(libexec, "ci-corepack");
const node = "/usr/local/bin/node";
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

function assertCiHost() {
  if (
    process.getuid() !== 0 ||
    process.env.GITHUB_ACTIONS !== "true" ||
    process.env.RUNNER_ENVIRONMENT !== "github-hosted" ||
    !/^\d+$/.test(process.env.GITHUB_RUN_ID ?? "") ||
    !import.meta.filename.startsWith("/home/runner/work/")
  )
    throw new Error(
      "Runtime registration requires a disposable GitHub-hosted runner",
    );
}

export async function registerCiRuntime(version) {
  assertCiHost();
  const reference =
    "/usr/local/bin/latex-renderer-ci-node" + version.split(".")[0];
  const digest = hash(await readFile(reference));
  if (
    hash(await readFile(node)) !== digest ||
    execFileSync(reference, ["--version"], { encoding: "utf8" }).trim() !==
      "v" + version
  )
    throw new Error("Unexpected setup-node copy");
  const record = join(libexec, "latex-renderer-runtime.json");
  const registration = JSON.parse(await readFile(record, "utf8"));
  registration.node = {
    source: "actions/setup-node@" + version,
    path: node,
    version,
    sha256: digest,
  };
  await writeFile(record + ".next", JSON.stringify(registration), {
    flag: "wx",
    mode: 0o644,
  });
  await rename(record + ".next", record);
}

// Provisioning needs Node 24. Give the installed predecessor independent
// copies of both pinned tools without changing the runner's pnpm shim.
export async function prepareUnregisteredRuntime() {
  assertCiHost();
  const runtime = "/usr/lib/n624-latex/runtime";
  const modules = "/usr/local/lib/node_modules";
  await mkdir(modules, { recursive: true, mode: 0o755 });
  await chmod("/usr/local/lib", 0o755);
  await cp(join(runtime, "corepack"), join(modules, "corepack"), {
    recursive: true,
  });
  await symlink(
    "../lib/node_modules/corepack/dist/corepack.js",
    "/usr/local/bin/corepack.next",
  );
  await rename("/usr/local/bin/corepack.next", "/usr/local/bin/corepack");
  await cp(join(runtime, "bin/node"), node + ".next");
  await rename(node + ".next", node);
  await unlink(join(libexec, "latex-renderer-runtime.json"));
}

export async function provisionCiRuntime(source, version) {
  assertCiHost();
  const { corepack: expected } = JSON.parse(
    await readFile(join(source, "deploy/apt/node-runtime.json"), "utf8"),
  );
  const archive = execFileSync(
    "/usr/bin/curl",
    [
      "--fail",
      "--silent",
      "--show-error",
      "--retry",
      "3",
      "--max-time",
      "60",
      "https://registry.npmjs.org/corepack/-/corepack-" +
        expected.version +
        ".tgz",
    ],
    { maxBuffer: 8 * 1024 * 1024 },
  );
  if (createHash("sha512").update(archive).digest("base64") !== expected.sha512)
    throw new Error("Unexpected Corepack archive");
  await mkdir(libexec, { recursive: true, mode: 0o755 });
  if (!(await lstat(libexec)).isDirectory())
    throw new Error("Invalid CI libexec directory");
  await chown(libexec, process.getuid(), process.getgid());
  await chmod(libexec, 0o755);
  await mkdir(corepack, { mode: 0o755 });
  execFileSync(
    "/usr/bin/tar",
    [
      "-xzf",
      "-",
      "--no-same-owner",
      "--no-same-permissions",
      "--strip-components=1",
      "-C",
      corepack,
    ],
    { input: archive },
  );
  const files = {};
  for (const name of await readdir(corepack, { recursive: true })) {
    const path = join(corepack, name);
    const info = await lstat(path);
    if (info.isDirectory()) continue;
    if (!info.isFile()) throw new Error("Unexpected Corepack entry");
    files[name] = hash(await readFile(path));
  }
  const metadata = JSON.parse(
    await readFile(join(corepack, "package.json"), "utf8"),
  );
  await symlink(
    join(corepack, metadata.bin.corepack),
    "/usr/local/bin/corepack.next",
  );
  await rename("/usr/local/bin/corepack.next", "/usr/local/bin/corepack");
  await writeFile(
    join(libexec, "latex-renderer-runtime.json"),
    JSON.stringify({
      corepack: {
        source: "sha512-" + expected.sha512,
        version: expected.version,
        path: corepack,
        files,
      },
    }),
    { flag: "wx", mode: 0o644 },
  );
  await registerCiRuntime(version);

  // The checkout and its ancestors belong to the runner. Give the host
  // drivers a sealed staging tree matching first setup instead.
  const staging = "/opt/latex-renderer/update-staging";
  await mkdir(staging, { recursive: true, mode: 0o755 });
  const root = join(await mkdtemp(join(staging, "initial-")), "assembly");
  await mkdir(root);
  execFileSync(
    "/usr/bin/cp",
    [
      "-RL",
      "--parents",
      "deploy/scripts",
      "deploy/systemd",
      "deploy/tmpfiles.d",
      "deploy/sudoers.d",
      "packages/server-setup-core/src",
      root,
    ],
    { cwd: source },
  );
  execFileSync("/usr/bin/chmod", ["-R", "go-w", root]);
  return root;
}

export function restoreInitialInventory(run, args) {
  try {
    run("/usr/bin/systemd-run", args);
  } catch (error) {
    if (error.status !== 75) throw error;
    throw new Error(
      "Initial Runtime inventory blocked by /run/latex-renderer-mutation/mutation.lock (exit 75)",
      { cause: error },
    );
  }
}
