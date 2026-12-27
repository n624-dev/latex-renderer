#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdtemp, open, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL, URL } from "node:url";
import { parseReleaseVersion } from "../scripts/release-version.mjs";

const [archive, tag] = process.argv.slice(2);
if (!archive || !tag?.startsWith("v") || process.argv.length !== 4)
  throw new Error("Usage: check-package.mjs PACKAGE.deb vX.Y.Z[-rc.N]");
const version = parseReleaseVersion(tag.slice(1));
const candidate = version.prerelease ? tag : undefined;
const deb = resolve(archive);
const command = (file, args) =>
  execFileSync(file, args, { encoding: "utf8" }).trim();
const dpkgDeb = "/usr/bin/dpkg-deb";
const [name, debVersion, arch] = command(dpkgDeb, [
  "--show",
  "--showformat=${Package} ${Version} ${Architecture}",
  deb,
]).split(" ");
const targets = new Map([
  ["amd64", { nodeArch: "x64", elfMachine: 62 }],
  ["arm64", { nodeArch: "arm64", elfMachine: 183 }],
]);
const target = targets.get(arch);
if (
  name !== "n624-latex" ||
  !target ||
  debVersion !== version.value.replace("-rc.", "~rc.")
)
  throw new Error(
    `Unexpected package metadata for ${tag}: ${name} ${debVersion} ${arch}`,
  );

// Keep executable paths independent of TMPDIR and the archive location.
// Extract below the private directory so package modes cannot change its mode.
const scratch = await mkdtemp("/var/tmp/n624-latex-deb-check-");
try {
  const work = join(scratch, "package");
  command(dpkgDeb, ["--extract", deb, work]);
  const library = join(work, "usr/lib/n624-latex");
  const runtime = join(library, "runtime/bin/node");
  const server = join(library, "server/deploy/scripts");
  const launcher = join(work, "usr/bin/n624-latex");
  await access(launcher, constants.X_OK);
  await access(runtime, constants.X_OK);
  const contents = command(dpkgDeb, ["--contents", deb]).split("\n");
  for (const tool of [
    "privileged-runtime.py",
    "install-github-cli.py",
    "updater-slot-entry.mjs",
    "prepare-legacy-upgrade.py",
    "managed-release.mjs",
    "server-host-commands.mjs",
    "server-setup-preflight.mjs",
    "release-build-policy.mjs",
    "github-cli.mjs",
    "upgrade-updater.sh",
    "upgrade-updater.mjs",
    "host-mutation-boot.mjs",
    "update-manager-helper-launcher.sh",
    "updater-activation.mjs",
    "updater-transport.mjs",
    "mutation-lock.mjs",
  ]) {
    const mode = tool.endsWith(".py") ? "-rwxr-xr-x" : "-rw-r--r--";
    const path = `./usr/lib/n624-latex/server/deploy/scripts/${tool}`;
    if (
      !contents.some(
        (line) =>
          line.startsWith(mode + " root/root ") && line.endsWith(" " + path),
      )
    )
      throw new Error(`Expected root-owned host tool ${tool}`);
    const source = new URL(`../scripts/${tool}`, import.meta.url);
    if (!(await readFile(join(server, tool))).equals(await readFile(source)))
      throw new Error(`Unexpected package contents for ${tool}`);
  }
  command("/bin/sh", ["-n", join(server, "upgrade-updater.sh")]);
  for (const args of [
    ["upgrade", "latest"],
    ["upgrade"],
    ["recover", "extra"],
  ]) {
    const result = spawnSync(launcher, [
      "server",
      "updater-bootstrap",
      ...args,
    ]);
    if (result.status !== 64)
      throw new Error("Expected explicit Updater bootstrap arguments");
  }
  const policy = JSON.parse(
    await readFile(join(server, "preflight.json"), "utf8"),
  );
  if (
    Object.keys(policy.messages).length !== 17 ||
    Object.values(policy.messages).some(
      (entry) =>
        !entry.policyPreflight ||
        !entry.preflightNotifyOnly ||
        !entry.preflightAutomatic,
    )
  )
    throw new Error("Expected translated preflight policy messages");
  if (
    policy.version !== version.value ||
    !policy.units?.[
      "latex-renderer-update-manager.service.d/zz-host-policy.conf"
    ]?.includes("privileged-runtime.py updater-controller") ||
    !/^[a-f0-9]{64}$/.test(
      policy.verifier?.[arch === "amd64" ? "x86_64" : "aarch64"] ?? "",
    )
  )
    throw new Error("Expected the installed host preflight policy");
  command("/usr/bin/python3", [
    "-I",
    "-B",
    "-S",
    "-c",
    "import sys; [compile(open(p,'rb').read(),p,'exec') for p in sys.argv[1:]]",
    ...[
      "privileged-runtime",
      "prepare-legacy-upgrade",
      "install-github-cli",
    ].map((name) => join(server, name + ".py")),
  ]);
  // Check the 64-bit little-endian ELF header and e_machine field without
  // executing the bundled binary on a host of the other architecture.
  const node = await open(runtime, "r");
  try {
    const header = Buffer.alloc(20);
    const { bytesRead } = await node.read(header);
    if (
      bytesRead !== header.length ||
      header.subarray(0, 6).toString("hex") !== "7f454c460201" ||
      header.readUInt16LE(18) !== target.elfMachine
    )
      throw new Error(`Bundled Node.js is not a Linux ${arch} ELF binary`);
  } finally {
    await node.close();
  }
  console.log(
    `PASS ${name} ${debVersion} ${arch} metadata, launcher and bundled Node.js ELF header`,
  );

  const native =
    process.platform === "linux" && process.arch === target.nodeArch;
  const checkNode = native ? runtime : process.execPath;
  if (native) {
    const pinned = JSON.parse(
      await readFile(join(library, "server/node-runtime.json"), "utf8"),
    );
    if (command(runtime, ["--version"]) !== `v${pinned.version}`)
      throw new Error("Bundled Node.js version differs from package metadata");
  }
  // Relocate the launcher to the extracted package. Model an empty host in
  // the child only, even if the machine doing the check has a live release.
  const freshHost = `
    import fs from "node:fs/promises";
    import { syncBuiltinESMExports } from "node:module";
    process.geteuid = () => 0;
    const lstat = fs.lstat;
    fs.lstat = async (path, ...args) => {
      if (path === "/opt/latex-renderer/current")
        throw Object.assign(new Error("No release"), { code: "ENOENT" });
      return lstat(path, ...args);
    };
    syncBuiltinESMExports();
  `;
  const relocated = (await readFile(launcher, "utf8"))
    .replace("root=/usr/lib/n624-latex", 'root="$CHECK_LIBRARY"')
    .replaceAll("/opt/latex-renderer/current", '"$root/current"')
    .replace(
      '"$root/runtime/bin/node"',
      '"$CHECK_NODE" --import "$CHECK_HOST"',
    );
  const runServer = (...args) =>
    spawnSync("/bin/sh", ["-c", relocated, "n624-latex", "server", ...args], {
      encoding: "utf8",
      timeout: 10000,
      env: {
        CHECK_LIBRARY: library,
        CHECK_NODE: checkNode,
        CHECK_HOST: "data:text/javascript," + encodeURIComponent(freshHost),
        LANG: "ja_JP.UTF-8",
      },
    });
  const help = runServer("--help");
  if (
    help.status !== 0 ||
    !help.stdout.includes("server restore --help") ||
    !help.stdout.includes("使い方")
  )
    throw new Error(`Packaged server --help failed: ${help.stderr}`);
  for (const file of ["latex-render-admin.mjs", "latex-render.cjs"]) {
    const result = spawnSync(
      checkNode,
      [join(library, "client/app", file), "--help"],
      { encoding: "utf8", timeout: 10000, env: { LC_ALL: "ja_JP.UTF-8" } },
    );
    if (result.status !== 0 || !result.stdout.includes("使い方"))
      throw new Error(`Packaged ${file} help failed: ${result.stderr}`);
  }
  const restore = runServer("restore", "--help");
  const japanese = JSON.parse(
    await readFile(join(server, "setup-locales/ja.json"), "utf8"),
  );
  if (
    restore.status !== 1 ||
    restore.stderr.trim() !== `n624-latex: ${japanese.restoreSetupRequired}`
  )
    throw new Error(
      `Unexpected fresh-host restore response: ${restore.stderr}`,
    );
  console.log("PASS Extracted server --help and restore --help before setup");

  // Supply only the context needed by the extracted, read-only schema handler.
  const schema = JSON.parse(
    command(checkNode, [
      "--input-type=module",
      "--eval",
      `
        const { runServerConfigCommand } = await import(process.argv[1]);
        process.exitCode = await runServerConfigCommand(
          ["config", "schema"],
          { authorized: true },
          { output: (value) => console.log(JSON.stringify(value)) },
        );
      `,
      pathToFileURL(join(server, "server-config-cli.mjs")).href,
    ]),
  );
  if (
    schema.ok !== true ||
    !schema.settings?.some(
      ({ name }) => name === "operator.artifactRetentionHours",
    )
  )
    throw new Error("The packaged server config schema is incomplete");
  console.log(
    `PASS Extracted server config schema (${native ? "bundled Node.js" : "host Node.js"})`,
  );

  const { selectSetupVersion } = await import(
    pathToFileURL(join(server, "n624-setup-version.mjs")).href
  );
  if (selectSetupVersion(debVersion, candidate) !== version.value)
    throw new Error(
      `The packaged setup version selector did not select ${tag}`,
    );
  console.log(`PASS Extracted setup version selection for ${tag}`);
  if (!native)
    console.log(`SKIP Bundled ${arch} Node.js execution on ${process.arch}`);
  console.log(
    `SKIP Installed launcher and host preflight. Run server setup${candidate ? ` --candidate ${candidate}` : ""} --plan on a disposable native host with the package installed.`,
  );
} finally {
  await rm(scratch, { recursive: true, force: true });
}
