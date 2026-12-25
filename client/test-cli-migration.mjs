import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import process from "node:process";
import { createInterface } from "node:readline";
import { buffer } from "node:stream/consumers";
import { pathToFileURL, URL } from "node:url";
import { promisify } from "node:util";
import yauzl from "yauzl";

const [previous, next] = await Promise.all(
  process.argv.slice(2).map(readDistribution),
);
assert(previous && next && previous.manifest.version !== next.manifest.version);
const execute = promisify(execFile);
const temporary = await mkdtemp(join(tmpdir(), "latex-renderer migration "));
const install = join(temporary, "client");
const bin = join(temporary, "bin");
const config = join(temporary, "config");
const windows = process.platform === "win32";
const environment = {
  HOME: temporary,
  USERPROFILE: temporary,
  XDG_CONFIG_HOME: config,
  XDG_DATA_HOME: join(temporary, "data"),
  APPDATA: config,
  LOCALAPPDATA: join(temporary, "data"),
  PATH: [bin, dirname(process.execPath), process.env.PATH].join(delimiter),
  TMPDIR: temporary,
  TMP: temporary,
  TEMP: temporary,
  ...(windows
    ? {
        SystemRoot: process.env.SystemRoot,
        ComSpec: process.env.ComSpec,
        WINDIR: process.env.WINDIR,
      }
    : {}),
};
const options = { cwd: temporary, env: environment, timeout: 30_000 };
let distribution = previous;
const server = createServer((request, response) => {
  const path = new URL(request.url, "http://localhost").pathname;
  if (path === "/manifest.json")
    response.end(JSON.stringify(distribution.manifest));
  else if (path === "/" + distribution.manifest.archive)
    response.end(distribution.bytes);
  else response.writeHead(404).end();
});
const legacyCredential = join(
  config,
  "latex-renderer",
  windows ? "credential.bin" : "credential",
);
const profileCredential = join(
  config,
  "latex-renderer",
  "connections",
  "profile-default.json",
);
const setupArguments = (mcpTarget = "none") => [
  "--install-directory",
  install,
  "--bin-directory",
  bin,
  "--skill-target",
  "none",
  "--mcp-target",
  mcpTarget,
  "--json",
];

try {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const baseUri = `http://127.0.0.1:${server.address().port}/`;
  environment.LATEX_RENDER_BASE_URL = baseUri;
  const installer = join(temporary, "legacy-install.mjs");
  await writeFile(installer, previous.installer, { flag: "wx" });
  const fixtureCredential = `lrk_${"a".repeat(32)}_${"A".repeat(43)}`;
  const command = execute(
    process.execPath,
    [installer, "--base-uri", baseUri, ...setupArguments(), "--api-key-stdin"],
    options,
  );
  command.child.stdin.end(fixtureCredential + "\n");
  assert.equal(
    JSON.parse((await command).stdout).result.credentialStored,
    true,
  );
  const needsConfirmation = await lstat(legacyCredential).then(
    () => true,
    (error) => {
      if (error.code !== "ENOENT") throw error;
      return false;
    },
  );
  const credential = needsConfirmation ? legacyCredential : profileCredential;
  const before = await readFile(credential);
  if (windows) assert(!before.includes(fixtureCredential));
  assert.equal(
    await run("latex-render", ["--version"]),
    previous.manifest.version,
  );
  const existingMcp = launcherPath("latex-renderer-mcp");
  await checkMcp(existingMcp);

  distribution = next;
  const probeClaude = !windows && previous.manifest.version === "1.7.8";
  const registration = join(temporary, "registered-command");
  if (probeClaude) {
    await writeFile(join(bin, "codex"), "#!/bin/sh\nexit 1\n", {
      flag: "wx",
      mode: 0o755,
    });
    // The client becomes available only after the update.
    await writeFile(
      join(bin, "claude"),
      `#!/bin/sh
set -eu
[ -f "$HOME/registered-command" ] || exit 1
if [ "$1" = --version ]; then
  [ "$LATEX_RENDER_SKIP_LAUNCHER_UPDATE" = 1 ]
  exit 0
fi
[ "$*" = "mcp get latex-renderer" ] || exit 1
command=$(cat "$HOME/registered-command")
"$command" </dev/null
printf 'Type: stdio\\nCommand: %s\\nArgs: \\n' "$command"
echo checked >> "$HOME/probes"
`,
      { flag: "wx", mode: 0o755 },
    );
  }
  // On Windows run the payload wrapper that the updater replaces. The first
  // MCP connection on Unix uses the registered payload command.
  const updater = launcherCommand(
    windows
      ? join(install, "bin", "latex-render.cmd")
      : launcherPath("latex-render"),
    [
      "setup",
      "--base-uri",
      baseUri,
      ...setupArguments(probeClaude ? "claude" : "none"),
    ],
  );
  const update = await execute(
    updater.executable,
    updater.args,
    updater.options,
  );
  assert.equal(update.stderr, "");
  const updated = JSON.parse(update.stdout);
  assert.equal(updated.success, true);
  assert.equal(updated.result.action, "updated");
  const admin = launcherPath("latex-render-admin");
  const pending = join(install, "app", "launchers.pending");
  const publicLauncher = launcherPath("n624-latex");
  if (previous.manifest.version === "1.7.8") {
    if (probeClaude)
      await writeFile(registration, join(install, "bin", "latex-renderer-mcp"));
    for (const args of [["doctor"], ["setup", "status"]]) {
      await run("n624-latex", [...args, "--json"]).catch((error) => {
        // An older credential may still need confirmation.
        assert.equal(error.code, 2);
        assert.equal(JSON.parse(error.stdout).success, true);
      });
    }
    if (probeClaude) {
      assert.equal(
        await readFile(join(temporary, "probes"), "utf8"),
        "checked\nchecked\n",
      );
      await rm(registration);
    }
    assert((await lstat(pending)).isFile());
    await assert.rejects(lstat(admin), { code: "ENOENT" });
    if (windows)
      assert.match(
        await readFile(publicLauncher, "utf8"),
        /managed external launcher v2/,
      );
    else
      assert.equal(
        (await lstat(join(install, "bin", "latex-render-admin"))).mode & 0o111,
        0,
      );
  }
  if (windows) await checkMcp(publicLauncher, ["mcp"]);
  else await checkMcp(join(install, "bin", "latex-renderer-mcp"));
  await assert.rejects(lstat(pending), { code: "ENOENT" });
  if (windows)
    assert.match(
      await readFile(publicLauncher, "utf8"),
      /managed external launcher v2/,
    );
  else assert((await lstat(admin)).isSymbolicLink());
  assert.match(
    await run("latex-render-admin", ["--help"]),
    /Usage: n624-latex admin/,
  );
  if (needsConfirmation) {
    await assert.rejects(
      run("n624-latex", ["auth", "status", "--json"]),
      (error) =>
        JSON.parse(error.stdout).error.code ===
        "CONNECTION_CONFIRMATION_REQUIRED",
    );
    const migration = JSON.parse(
      await run("n624-latex", [
        "connection",
        "migrate",
        "default",
        baseUri,
        "--confirm-origin",
        "--json",
      ]),
    );
    assert.equal(migration.success, true);
    const saved = await readFile(profileCredential, "utf8");
    assert.equal(JSON.parse(saved).origin, new URL(baseUri).origin);
    if (windows) assert(!saved.includes(fixtureCredential));
  }
  for (const name of ["latex-render", "n624-latex"]) {
    assert.equal(await run(name, ["--version"]), next.manifest.version);
    assert.equal(
      JSON.parse(await run(name, ["auth", "status", "--json"])).result
        .configured,
      true,
    );
  }
  assert(before.equals(await readFile(credential)));
  await checkMcp(existingMcp);
  await checkMcp(publicLauncher, ["mcp"]);
  await checkMcp(launcherPath("latex-render"), ["mcp"]);
  if (previous.manifest.version === "1.7.8") {
    await uninstall();
    await checkRollback(installer, baseUri);
  }
  process.stdout.write(
    `Packaged CLI migration passed on ${process.platform}.\n`,
  );
} finally {
  server.closeAllConnections();
  if (server.listening) await new Promise((resolve) => server.close(resolve));
  try {
    if (windows) {
      // Remove the fixture's user PATH entry even when an assertion failed.
      const uninstaller = join(install, "uninstall.mjs");
      if (await lstat(uninstaller).catch(() => undefined)) {
        await uninstall();
      }
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

async function uninstall() {
  await execute(
    process.execPath,
    [
      join(install, "uninstall.mjs"),
      "--install-directory",
      install,
      "--bin-directory",
      bin,
    ],
    options,
  );
}

async function checkRollback(installer, baseUri) {
  const args = [installer, "--base-uri", baseUri, ...setupArguments()];
  distribution = previous;
  await execute(process.execPath, args, options);
  const admin = launcherPath("latex-render-admin");
  await assert.rejects(lstat(admin), { code: "ENOENT" });

  // Start the registered server during the released installer's final
  // inspection, then report a connection read failure to that installer.
  const hook = join(temporary, "inspection.mjs");
  const server = launcherCommand(launcherPath("latex-renderer-mcp"), []);
  await writeFile(
    hook,
    `import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { execFileSync } from "node:child_process";
const open = fs.open;
fs.open = async (path, ...args) => {
  if (path !== ${JSON.stringify(join(dirname(profileCredential), "default"))})
    return open(path, ...args);
  execFileSync(${JSON.stringify(server.executable)}, ${JSON.stringify(server.args)}, {
    windowsVerbatimArguments: ${windows}, stdio: "ignore"
  });
  throw new Error("Connection read failed");
};
syncBuiltinESMExports();
`,
  );
  distribution = next;
  await assert.rejects(
    execute(
      process.execPath,
      ["--import", pathToFileURL(hook).href, ...args],
      options,
    ),
    (error) =>
      JSON.parse(error.stdout).error.message === "Connection read failed",
  );
  const leftover = await lstat(admin);
  assert(windows ? leftover.isFile() : leftover.isSymbolicLink());
  for (const name of ["latex-render", "n624-latex"])
    assert.equal(await run(name, ["--version"]), previous.manifest.version);
  await checkMcp(launcherPath("latex-renderer-mcp"));

  const update = await execute(process.execPath, args, options);
  assert.equal(JSON.parse(update.stdout).result.action, "updated");
  await checkMcp(launcherPath("latex-renderer-mcp"));
  assert.equal((await lstat(admin)).ino, leftover.ino);
  assert.match(
    await run("latex-render-admin", ["--help"]),
    /Usage: n624-latex admin/,
  );
  await uninstall();
  await assert.rejects(lstat(admin), { code: "ENOENT" });
}

async function readDistribution(path) {
  const name = basename(path);
  const version =
    /^latex-renderer-client-(\d+\.\d+\.\d+(?:-rc\.[1-9]\d*)?)\.zip$/.exec(
      name,
    )?.[1];
  assert(version, "Unexpected client release archive name");
  const bytes = await readFile(path);
  const zip = await yauzl.fromBufferPromise(bytes, {
    lazyEntries: true,
    strictFileNames: true,
  });
  let installer;
  try {
    for await (const entry of zip.eachEntry()) {
      if (entry.fileName === "latex-renderer-client/install.mjs") {
        assert(entry.uncompressedSize < 4 * 1024 ** 2);
        installer = await buffer(await zip.openReadStreamPromise(entry));
        break;
      }
    }
  } finally {
    zip.close();
  }
  assert(installer);
  return {
    bytes,
    installer,
    manifest: {
      version,
      archive: name,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      size: bytes.length,
      minimumNodeVersion: "24.0.0",
    },
  };
}

function launcherPath(name) {
  return join(bin, name + (windows ? ".cmd" : ""));
}

function launcherCommand(path, args) {
  if (!windows) return { executable: path, args, options };
  assert([path, ...args].every((value) => !/["%\r\n]/.test(value)));
  const quoted = [path, ...args].map((value) => `"${value}"`).join(" ");
  return {
    executable: environment.ComSpec,
    args: ["/d", "/s", "/c", `"${quoted}"`],
    options: { ...options, windowsVerbatimArguments: true },
  };
}

async function run(name, args) {
  const command = launcherCommand(launcherPath(name), args);
  return (
    await execute(command.executable, command.args, command.options)
  ).stdout.trim();
}

async function checkMcp(path, args = []) {
  const command = launcherCommand(path, args);
  const child = spawn(command.executable, command.args, {
    ...command.options,
    stdio: ["pipe", "pipe", "ignore"],
  });
  const closed = new Promise((resolve) => child.once("close", resolve));
  const lines = createInterface({ input: child.stdout });
  try {
    const response = new Promise((resolve, reject) => {
      child.once("error", reject);
      lines.once("line", resolve);
      lines.once("close", () => reject(new Error("No MCP response")));
    });
    child.stdin.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "cli-migration", version: "1" },
        },
      }) + "\n",
    );
    assert(JSON.parse(await response).result?.serverInfo?.name);
  } finally {
    child.stdin.end();
    lines.close();
    await closed;
  }
}
