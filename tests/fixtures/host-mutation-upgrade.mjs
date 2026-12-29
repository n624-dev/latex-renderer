import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { fstatSync } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  open,
  readFile,
  readlink,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { packageUpdaterTools } from "../../deploy/package-updater.mjs";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  adoptLegacyMutationLock,
  ensureUpdaterAccount,
  preparePendingHostMutation,
  stageHostMutationBoot,
} from "../../deploy/scripts/host-mutation-policy.mjs";
import {
  provisionHostMutationBoot,
  readHostMutationLayoutReady,
  recoverSelectedApplication,
  selectedBootRelease,
  verifyHostMutationLayout,
} from "../../deploy/scripts/host-mutation-boot.mjs";
import { installUpdaterBootstrap } from "../../deploy/scripts/install-updater-bootstrap.mjs";
import {
  findLegacyMutationHolder,
  heldMutationIdentity,
  verifyDirectMutationLocks,
} from "../../deploy/scripts/legacy-mutation-holder.mjs";
import {
  acquireMutationLockOnHandle,
  openHostMutationLockForPath,
  prepareRuntimeMutationLockForPath,
  sameInode,
} from "../../deploy/scripts/mutation-lock.mjs";
import { runWithDirectMutationLocks } from "../../deploy/scripts/direct-mutation-lock.mjs";
import {
  UpdaterSlots,
  updaterEnvelope,
} from "../../deploy/scripts/updater-slots.mjs";

process.umask(0o022);
const [action, root, ...args] = process.argv.slice(2);
const paths = {
  directory: join(root, "mutation"),
  socketDirectory: join(root, "socket"),
  toolsMarker: join(root, "host-mutation-v1/host-tools-v1-ready"),
  rootUid: process.getuid(),
  updaterUid: process.getuid(),
  gid: process.getgid() || 1000,
};
const legacyPath = join(paths.socketDirectory, "mutation.lock");
const protectedPath = join(paths.directory, "mutation.lock");
const bootstrap = join(root, "bootstrap-v1");
const libexec = join(root, "usr/local/libexec");
const marker = join(root, "host-mutation-v1/ready");
const runner = join(root, "predecessor", "updater-bootstrap.mjs");
const listener = join(paths.socketDirectory, "sock");
const pidFile = join(root, "controller.pid");
const slots = new UpdaterSlots(root);
const self = fileURLToPath(import.meta.url);
const old = (name, tag = "v1.7.2") =>
  execFileSync("git", ["show", `${tag}:deploy/scripts/${name}`], {
    encoding: "utf8",
  });
const modules = [
  "updater-entry.mjs",
  "updater-bootstrap.mjs",
  "updater-slots.mjs",
  "release-archive.mjs",
  "release-attestation.mjs",
  "release-version.mjs",
  "published-release.mjs",
  "mutation-lock.mjs",
];

function probe(path, code) {
  const result = spawnSync(
    "/usr/bin/flock",
    ["-xn", "-E", "75", path, "/usr/bin/true"],
    {
      encoding: "utf8",
    },
  );
  assert.equal(result.status, code, result.stderr);
}

async function stagePolicyInstaller() {
  const scripts = join(root, "candidate/deploy/scripts");
  await mkdir(scripts, { recursive: true });
  await mkdir(dirname(libexec), { recursive: true });
  await mkdir(join(root, "units"));
  const getent = join(root, "getent");
  await writeFile(
    getent,
    `#!/bin/sh
case "$1" in
  group) printf 'latex-renderer:x:${paths.gid}:\\n' ;;
  passwd) printf 'latex-renderer-update:x:301:${paths.gid}::/var/lib/latex-renderer/update-manager:/usr/sbin/nologin\\n' ;;
  *) exit 2 ;;
esac
`,
    { mode: 0o755 },
  );
  for (const name of [
    ...modules,
    "host-mutation-boot.mjs",
    "host-mutation-policy.mjs",
    "server-install-store.mjs",
    "server-install-transaction.mjs",
    "server-install-files.mjs",
    "github-cli.mjs",
    "privileged-runtime.py",
    "install-github-cli.py",
    "install-updater-bootstrap.mjs",
    "updater-slot-entry.mjs",
    "updater-transport.mjs",
    "updater-activation.mjs",
    "update-manager-helper-launcher.sh",
    "legacy-mutation-holder.mjs",
  ]) {
    let contents = await readFile(join("deploy/scripts", name), "utf8");
    if (name === "server-install-store.mjs")
      contents = contents
        .replace('parent === "/"', "parent === " + JSON.stringify(root))
        .replace("gid: this.uid", "gid: process.getgid()");
    // Run the real installer and mount operations against private paths.
    if (
      [
        "host-mutation-boot.mjs",
        "host-mutation-policy.mjs",
        "server-install-files.mjs",
        "mutation-lock.mjs",
      ].includes(name)
    )
      contents = contents
        .replaceAll("/opt/latex-renderer/updater", root)
        .replaceAll(
          "/opt/latex-renderer/generation-locks",
          join(root, "generation-locks"),
        )
        .replace('directory !== "/"', `directory !== ${JSON.stringify(root)}`)
        .replaceAll("/usr/local/libexec", libexec)
        .replaceAll("/etc/systemd/system", join(root, "units"))
        .replaceAll("/etc/tmpfiles.d", join(root, "tmpfiles.d"))
        .replaceAll("/etc/latex-renderer", join(root, "etc"))
        .replaceAll("/usr/bin/systemctl", "/usr/bin/true")
        .replace(
          'execFileSync("/usr/bin/python3", [',
          'execFileSync("/usr/bin/true", [',
        )
        .replace(
          "restrictMutationAccess(file, updaterUid);",
          "restrictMutationAccess(file, 0);",
        )
        .replace(
          "restrictMutationAccess(existing, updaterUid);",
          "restrictMutationAccess(existing, 0);",
        )
        .replace(
          "restrictMutationAccess(handle, updaterUid);",
          "restrictMutationAccess(handle, 0);",
        )
        .replaceAll("/usr/bin/getent", getent)
        .replaceAll("/run/latex-renderer-mutation", paths.directory)
        .replaceAll("/run/latex-renderer", paths.socketDirectory);
    await writeFile(join(scripts, name), contents);
  }
  return scripts;
}

async function packageCandidateTools(scripts) {
  await writeFile(
    join(dirname(scripts), "updater-files.json"),
    JSON.stringify(
      (await readdir(scripts)).map((name) => "deploy/scripts/" + name),
    ),
  );
  await packageUpdaterTools(join(scripts, "../.."));
}

async function listenerPid() {
  return Number(await readFile(pidFile, "utf8").catch(() => "0"));
}
async function stopListener() {
  const pid = await listenerPid();
  if (pid > 0) {
    try {
      process.kill(pid, "SIGTERM");
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
  }
  await rm(pidFile, { force: true });
  await rm(listener, { force: true });
}

if (action === "standalone") {
  const scripts = await stagePolicyInstaller();
  const candidate = join(root, "candidate");
  await slots.initialize();
  await mkdir(dirname(marker));
  await writeFile(marker, "1\n");
  await provisionHostMutationBoot({ ...paths, ready: true });
  for (const name of [
    "update-manager.mjs",
    "update-manager-helper.mjs",
    "updater-status.mjs",
    "release-build-policy.mjs",
  ])
    await writeFile(
      join(scripts, name),
      await readFile(join("deploy/scripts", name)),
    );
  // Supply a local verifier probe for the private mount fixture.
  await writeFile(
    join(scripts, "github-cli.mjs"),
    `
    export const githubCliEnvironment = () => ({});
    export const resolveGitHubCli = () => ({ close() {} });
  `,
  );
  await packageCandidateTools(scripts);
  const nominate = async (version, commit) => {
    const envelope = await updaterEnvelope(candidate, {
      version,
      commit: commit.repeat(40),
    });
    await slots.nominate(await slots.stage(candidate, envelope));
  };
  await nominate("1.7.4", "a");
  await nominate("9.9.9", "b");
  let preparations = 0;
  const activate = async () => {
    assert(await slots.begin());
    const running = (await slots.verify((await slots.state()).current)).root;
    const policy = await import(
      join(running, "deploy/scripts/host-mutation-policy.mjs")
    );
    const { ensureHostMutationReady } = await import(
      join(running, "deploy/scripts/host-mutation-boot.mjs")
    );
    const prepare = async () => {
      await policy.preparePendingHostMutation(slots, running);
      preparations++;
    };
    return (options = {}, install = prepare) =>
      ensureHostMutationReady(install, { ...paths, marker, ...options });
  };
  const ready = await activate();
  // Installation must reject an unsafe ancestor before creating libexec.
  for (const parent of [join(root, "usr"), dirname(libexec)]) {
    await chmod(parent, 0o775);
    await assert.rejects(ready(), /Invalid host mutation policy directory/);
    await assert.rejects(lstat(libexec), { code: "ENOENT" });
    await chmod(parent, 0o755);
  }
  await ready();
  await ready();
  assert.equal(preparations, 1);
  assert.equal(await readFile(paths.toolsMarker, "utf8"), "1\n");
  for (const name of ["privileged-runtime.py", "install-github-cli.py"]) {
    const installed = join(libexec, name);
    assert.equal((await lstat(installed)).mode & 0o7777, 0o755);
    assert.deepEqual(
      await readFile(installed),
      await readFile(join(scripts, name)),
    );
  }
  const entry = join(libexec, "latex-renderer-updater-slot-entry.mjs");
  assert.equal((await lstat(entry)).mode & 0o7777, 0o644);
  assert.deepEqual(
    await readFile(entry),
    await readFile(join(scripts, "updater-slot-entry.mjs")),
  );
  const guard = join(libexec, "privileged-runtime.py");
  for (const directory of [join(root, "usr"), dirname(libexec), libexec]) {
    await chmod(directory, 0o775);
    await assert.rejects(
      ready({}, assert.fail),
      /Invalid host mutation policy directory/,
    );
    await chmod(directory, 0o755);
  }
  for (const [path, error] of [
    [dirname(libexec), /Invalid host mutation policy directory/],
    [libexec, /Invalid host mutation policy directory/],
    [guard, { code: "ELOOP" }],
  ]) {
    const saved = path + ".saved";
    await rename(path, saved);
    await symlink(saved, path);
    await assert.rejects(ready(), error);
    await rm(path);
    await rename(saved, path);
  }
  assert.equal(preparations, 1);
  await assert.rejects(
    ready({ checkVerifier: async () => false }),
    /did not record completion/,
  );
  assert.equal(preparations, 2);
  await slots.finish();

  const original = await readFile(guard, "utf8");
  const updated = original + "\n# Updated host requirements\n";
  await writeFile(join(scripts, "privileged-runtime.py"), updated);
  await rm(join(scripts, "host-tools.mjs"));
  await packageCandidateTools(scripts);
  const previous = await slots.state();
  await nominate("9.9.10", "c");
  const next = await activate();
  const selected = (await slots.state()).current;
  await assert.rejects(
    next({}, async () => {}),
    /did not record completion/,
  );
  // Preparation completes, but the subsequent verifier check fails.
  await assert.rejects(
    next({ checkVerifier: async () => false }),
    /did not record completion/,
  );
  assert.equal(preparations, 3);
  assert.equal(await readFile(guard, "utf8"), updated);
  assert(await slots.recover());
  const resumed = await slots.state();
  assert.deepEqual(resumed, previous);
  assert.equal(resumed.pending, null);
  const controller = await slots.verify(resumed.current);
  const { updaterStatus } = await import(
    join(controller.root, "deploy/scripts/updater-status.mjs")
  );
  const status = await updaterStatus({ slots });
  assert.equal(status.status, "ready");
  assert.equal(status.running.slotId, previous.current);

  // Re-nomination must check the selected bundle again even with both markers.
  const installer = join(libexec, "install-github-cli.py");
  const expected = await readFile(join(scripts, "install-github-cli.py"));
  await writeFile(installer, new Uint8Array(expected.length));
  await slots.nominate(selected);
  const retry = await activate();
  await retry();
  await retry();
  assert.equal(preparations, 4);
  assert.deepEqual(await readFile(installer), expected);
  assert.equal(await readFile(guard, "utf8"), updated);
  await slots.finish();

  await slots.nominate((await slots.state()).previous);
  const rollback = await activate();
  await rollback();
  assert.equal(preparations, 5);
  assert.equal(await readFile(guard, "utf8"), original);
  assert((await slots.state()).pending);
  await slots.finish();

  // A manual upgrade publishes both revised tools under the existing admission.
  for (const name of ["upgrade-updater", "is-main-module", "managed-release"])
    await writeFile(
      join(scripts, name + ".mjs"),
      await readFile("deploy/scripts/" + name + ".mjs"),
    );
  await writeFile(
    join(scripts, "updater-slot-entry.mjs"),
    "// Revised host entry\n",
  );
  const target = { version: "9.9.11", commit: "d".repeat(40) };
  const envelope = await updaterEnvelope(candidate, target);
  await writeFile(
    join(candidate, ".latex-renderer-updater.json"),
    JSON.stringify(envelope),
  );
  const { runBootstrap } = await import(join(scripts, "upgrade-updater.mjs"));
  const held = await acquireMutationLockOnHandle(
    await open(protectedPath, "r"),
  );
  const helper = await acquireMutationLockOnHandle(
    await open(join(root, "helper.lock"), "a+"),
  );
  globalThis[Symbol.for("latex-renderer.admission")] = (fd) =>
    [held, helper].find((lock) => sameInode(fstatSync(fd), fstatSync(lock.fd)))
      ?.fd;
  try {
    await runBootstrap(slots, ["upgrade", target.version], {
      download: async () => ({ ...target, source: candidate }),
      systemctl() {},
      watch: async () => {},
      check: async () => {},
      run: async (verb) => {
        assert.equal(verb, "activate");
        probe(protectedPath, 75);
        probe(join(root, "helper.lock"), 75);
        probe(join(dirname(marker), "provision.lock"), 0);
        assert.equal(await readFile(guard, "utf8"), updated);
        assert.equal(await readFile(entry, "utf8"), "// Revised host entry\n");
        assert(await slots.begin());
        const selected = await slots.verify((await slots.state()).current);
        const boot = await import(
          join(selected.root, "deploy/scripts/host-mutation-boot.mjs")
        );
        await boot.ensureHostMutationReady(assert.fail, { ...paths, marker });
        await slots.finish();
      },
    });
  } finally {
    delete globalThis[Symbol.for("latex-renderer.admission")];
    await helper.release();
    await held.release();
  }
} else if (action === "direct") {
  const [layout] = args;
  await stagePolicyInstaller();
  if (layout === "migrated")
    await provisionHostMutationBoot({ ...paths, ready: true });
  if (layout.startsWith("legacy")) {
    await provisionHostMutationBoot({ ...paths, ready: false });
    await writeFile(legacyPath, "", { mode: 0o660 });
  }
  if (layout === "legacy-with-protected")
    await prepareRuntimeMutationLockForPath(paths.directory, paths);
  if (layout === "legacy-placeholder") {
    await mkdir(paths.directory, { mode: 0o750 });
    await writeFile(protectedPath, "", { mode: 0 });
  }
  const placeholder =
    layout === "legacy-placeholder"
      ? await lstat(protectedPath, { bigint: true })
      : null;
  const run = (...extra) =>
    runWithDirectMutationLocks(
      "/bin/sh",
      [
        "-ec",
        '"$@"',
        "sh",
        process.execPath,
        self,
        "direct-install",
        root,
        layout,
        ...extra,
      ],
      paths,
    );
  if (layout.startsWith("legacy")) {
    const held = await acquireMutationLockOnHandle(await open(legacyPath, "r"));
    try {
      assert.equal(await run(), 75);
    } finally {
      await held.release();
    }
  }
  if (layout === "legacy-with-protected") {
    const provisioning = await acquireMutationLockOnHandle(
      await open(paths.directory, "r"),
    );
    try {
      await chmod(paths.directory, 0o700);
      await assert.rejects(
        prepareRuntimeMutationLockForPath(paths.directory, paths),
        { code: "MUTATION_LOCK_BUSY" },
      );
      assert.equal((await lstat(paths.directory)).mode & 0o777, 0o700);
    } finally {
      await chmod(paths.directory, 0o750);
      await provisioning.release();
    }
    const reader = await open(protectedPath, "r");
    try {
      assert.equal(await run("reader"), 0);
      assert(
        sameInode(
          await reader.stat({ bigint: true }),
          await lstat(protectedPath, { bigint: true }),
        ),
      );
    } finally {
      await reader.close();
    }
    const held = await acquireMutationLockOnHandle(
      await open(protectedPath, "r"),
    );
    try {
      assert.equal(await run(), 75);
      // Failure to take the protected inode releases the legacy inode.
      probe(legacyPath, 0);
    } finally {
      await held.release();
    }
  }
  if (layout.startsWith("legacy") && layout !== "legacy-with-protected") {
    assert.equal(await run("fail"), 78);
    if (placeholder) {
      const after = await lstat(protectedPath, { bigint: true });
      assert(sameInode(after, placeholder));
      assert.equal(after.mode & 0o7777n, 0n);
    } else await assert.rejects(lstat(protectedPath), { code: "ENOENT" });
  }
  if (layout === "legacy-managed") {
    const held = await acquireMutationLockOnHandle(await open(legacyPath, "r"));
    try {
      const install = spawnSync(
        process.execPath,
        [self, "managed-install", root, layout],
        { stdio: ["ignore", "pipe", "pipe", held.fd], encoding: "utf8" },
      );
      assert.equal(install.status, 0, install.stderr);
      probe(protectedPath, 75);
    } finally {
      await held.release();
    }
  } else assert.equal(await run(), 0);
  const { acquireRootControllerMutationLock } =
    await import("../../deploy/scripts/host-mutation-policy.mjs");
  const retry = await acquireRootControllerMutationLock(paths);
  probe(legacyPath, 75);
  await retry.release();
  probe(protectedPath, 0);
  probe(legacyPath, 0);
} else if (action === "direct-install" || action === "managed-install") {
  const [layout, failure] = args;
  const direct = action === "direct-install";
  let holder;
  if (direct) {
    const { protectedLock, legacy } = await verifyDirectMutationLocks(
      paths.directory,
      paths.socketDirectory,
    );
    assert.equal(Boolean(legacy), layout.startsWith("legacy"));
    assert.equal(
      Boolean(protectedLock),
      !legacy || layout === "legacy-with-protected",
    );
    if (protectedLock) probe(protectedPath, 75);
    if (legacy) {
      assert.equal((await lstat(paths.socketDirectory)).mode & 0o7777, 0o1770);
      assert.equal((await lstat(legacyPath)).uid, 0);
    }
    if (layout === "fresh")
      await assert.rejects(lstat(legacyPath), { code: "ENOENT" });
    else probe(legacyPath, 75);
    assert.equal(
      await runWithDirectMutationLocks("/usr/bin/false", [], paths),
      75,
    );
    holder = legacy ?? protectedLock;
  } else holder = await heldMutationIdentity("self", 3);
  if (failure === "reader") {
    const { installHostMutationPolicy } = await import(
      join(root, "candidate/deploy/scripts/host-mutation-policy.mjs")
    );
    await assert.rejects(
      installHostMutationPolicy(join(root, "candidate"), { direct }),
      { code: "MUTATION_LOCK_BUSY" },
    );
  } else if (failure) process.exitCode = 78;
  else {
    const { installHostMutationPolicy } = await import(
      join(root, "candidate/deploy/scripts/host-mutation-policy.mjs")
    );
    await installHostMutationPolicy(
      join(root, "candidate"),
      direct ? { direct } : { fd: 3 },
    );
    for (const name of ["privileged-runtime.py", "install-github-cli.py"]) {
      const path = join(libexec, name);
      const info = await lstat(path);
      assert.equal(info.mode & 0o7777, 0o755);
      assert.equal(info.uid, 0);
      assert.deepEqual(
        await readFile(path),
        await readFile(join("deploy/scripts", name)),
      );
    }
    assert.equal(await readFile(marker, "utf8"), "1\n");
    await verifyHostMutationLayout(paths);
    if (direct) {
      const { acquireRootControllerMutationLock } =
        await import("../../deploy/scripts/host-mutation-policy.mjs");
      await assert.rejects(acquireRootControllerMutationLock(paths), {
        code: "MUTATION_LOCK_BUSY",
      });
    }
    assert(sameInode(await lstat(protectedPath, { bigint: true }), holder));
    probe(protectedPath, 75);
    probe(legacyPath, 75);
    if (layout === "legacy-with-protected")
      await assert.rejects(
        acquireMutationLockOnHandle(await open("/proc/self/fd/9", "r")),
        {
          code: "MUTATION_LOCK_BUSY",
        },
      );
  }
} else if (action === "listen") {
  process.chdir(args[0]);
  createServer((_request, response) => response.end("ok")).listen(listener);
} else if (action === "systemctl") {
  const [verb] = args;
  if (verb === "show") {
    process.stdout.write(String(await listenerPid()));
  } else if (verb === "stop") {
    await stopListener();
  } else if (verb === "start") {
    const policy = await import(
      join(root, "candidate/deploy/scripts/host-mutation-policy.mjs")
    );
    const state = await slots.state();
    assert(state.pending);
    const running = await slots.verify(state.current);
    await preparePendingHostMutation(slots, running.root, (release) =>
      installUpdaterBootstrap(release, slots, async () => {
        await policy.adoptLegacyMutationLock({
          ...paths,
          getHolder: () =>
            findLegacyMutationHolder(null, {
              activation: true,
              bootstrapEntrypoint: runner,
            }),
        });
        const fd = await openHostMutationLockForPath(
          paths.directory,
          paths.rootUid,
        );
        await assert.rejects(acquireMutationLockOnHandle(fd), {
          code: "MUTATION_LOCK_BUSY",
        });
        await writeFile(join(root, "handoff"), "verified");
      }),
    );
    const child = spawn(
      process.execPath,
      [self, "listen", root, running.root],
      {
        detached: true,
        stdio: "ignore",
      },
    );
    child.unref();
    await writeFile(pidFile, String(child.pid));
  } else throw new Error("Unexpected fixture service action");
} else if (action === "upgrade") {
  const candidate = join(root, "candidate");
  const candidateScripts = await stagePolicyInstaller();
  await slots.initialize();
  await mkdir(bootstrap, { mode: 0o755 });
  await mkdir(dirname(runner), { mode: 0o755 });
  await mkdir(join(root, "staging"));
  await mkdir(join(root, "secrets"));
  await writeFile(join(root, "secrets/update-manager-token"), "fixture");
  await provisionHostMutationBoot({ ...paths, ready: false });
  await writeFile(legacyPath, "", { mode: 0o660 });
  const before = await lstat(legacyPath, { bigint: true });

  for (const name of [
    ...modules,
    "update-manager.mjs",
    "update-manager-helper.mjs",
  ])
    await writeFile(
      join(candidateScripts, name),
      await readFile(join("deploy/scripts", name)),
      { mode: 0o644 },
    );
  for (const name of modules)
    await writeFile(join(bootstrap, name), old(name), { mode: 0o644 });

  await writeFile(join(candidate, "package.json"), "{}");
  await writeFile(
    join(candidate, "deploy/updater-files.json"),
    JSON.stringify([
      "package.json",
      ...[...modules, "update-manager.mjs", "update-manager-helper.mjs"].map(
        (name) => `deploy/scripts/${name}`,
      ),
    ]),
  );
  const predecessor = await updaterEnvelope(candidate, {
    version: "1.7.2",
    commit: "a".repeat(40),
  });
  const version = "9.9.9";
  const commit = "b".repeat(40);
  const envelope = await updaterEnvelope(candidate, { version, commit });
  await slots.nominate(await slots.stage(candidate, predecessor));
  const application = join(root, "released-application");
  await mkdir(application);
  await symlink(application, join(root, "current"));
  await writeFile(
    join(candidate, ".latex-renderer-updater.json"),
    JSON.stringify(envelope),
  );

  const systemctl = join(root, "systemctl");
  const runuser = join(root, "runuser");
  await writeFile(
    systemctl,
    `#!${process.execPath}\nimport {pathToFileURL} from "node:url";
    import process from "node:process";
    process.argv.splice(1, 1, ${JSON.stringify(self)}, "systemctl", ${JSON.stringify(root)});
    await import(pathToFileURL(process.argv[1]));\n`,
    { mode: 0o755 },
  );
  await writeFile(runuser, "#!/bin/sh\nprintf null\n", { mode: 0o755 });

  const cliPaths = [
    ["/opt/latex-renderer/updater", root],
    ["/opt/latex-renderer/update-staging", join(root, "staging")],
    ["/etc/latex-renderer", root],
    ["/run/latex-renderer/update-manager.sock", listener],
    ["/usr/bin/systemctl", systemctl],
    ["/usr/sbin/runuser", runuser],
  ];
  let program = old("updater-bootstrap.mjs");
  for (const [from, to] of cliPaths) program = program.replaceAll(from, to);
  await writeFile(runner, program);
  await writeFile(
    join(dirname(runner), "updater-slots.mjs"),
    old("updater-slots.mjs"),
  );
  await writeFile(
    join(dirname(runner), "mutation-lock.mjs"),
    old("mutation-lock.mjs").replaceAll(
      "/run/latex-renderer/mutation.lock",
      legacyPath,
    ),
  );
  await writeFile(
    join(dirname(runner), "published-release.mjs"),
    `export const downloadPublishedRelease = async () => (${JSON.stringify({ source: candidate, version, commit })});\n`,
  );

  try {
    execFileSync(process.execPath, [runner, "upgrade", version], {
      stdio: "inherit",
      timeout: 45_000,
    });
    assert.equal(await readFile(join(root, "handoff"), "utf8"), "verified");
    const selected = await slots.state();
    assert.equal(selected.pending, null);
    assert.equal(
      (await slots.verify(selected.current)).envelope.version,
      version,
    );
    const primary = await openHostMutationLockForPath(
      paths.directory,
      paths.rootUid,
    );
    try {
      assert(sameInode(before, await primary.stat({ bigint: true })));
    } finally {
      await primary.close();
    }
    assert.equal((await lstat(join(root, "current"))).isSymbolicLink(), true);
  } finally {
    await stopListener();
  }
} else if (action === "interrupt") {
  const [side] = args;
  const scripts = await stagePolicyInstaller();
  await packageCandidateTools(scripts);
  const { ensureHostMutationReady } = await import(
    join(scripts, "host-mutation-boot.mjs")
  );
  await mkdir(bootstrap);
  await provisionHostMutationBoot({ ...paths, ready: false });
  await writeFile(legacyPath, "", { mode: 0o660 });
  const held = await acquireMutationLockOnHandle(await open(legacyPath, "r"));
  const original = await lstat(legacyPath, { bigint: true });
  try {
    for (const name of modules)
      await writeFile(join(bootstrap, name), old(name));
    const installer = join(scripts, "interrupt.mjs");
    await writeFile(
      installer,
      `
      import { installHostMutationPolicy } from './host-mutation-policy.mjs';
      import { policyReady } from './host-mutation-boot.mjs';
      import { UpdaterSlots } from './updater-slots.mjs';
      const side = process.argv[2];
      const atomic = UpdaterSlots.prototype.atomic;
      UpdaterSlots.prototype.atomic = async function (path, contents, mode) {
        if (path === policyReady && side === 'before') process.kill(process.pid, 'SIGKILL');
        await atomic.call(this, path, contents, mode);
        if (path === policyReady && side === 'after') process.kill(process.pid, 'SIGKILL');
      };
      await installHostMutationPolicy(${JSON.stringify(join(root, "candidate"))}, { fd: 3 });
    `,
    );
    const runInstaller = (phase) =>
      execFileSync(process.execPath, [installer, phase], {
        stdio: ["ignore", "pipe", "pipe", held.fd],
        timeout: 20_000,
      });
    await assert.rejects(async () => runInstaller(side), { signal: "SIGKILL" });
    const protectedPath = join(paths.directory, "mutation.lock");
    assert(sameInode(original, await lstat(protectedPath, { bigint: true })));
    const interrupted = join(root, "host-policy-installer.json");
    const guard = join(libexec, "privileged-runtime.py");
    const before = await Promise.all(
      [interrupted, guard].map((path) => readFile(path)),
    );
    const transaction = join(root, "etc/installation-transaction");
    await mkdir(transaction, { recursive: true, mode: 0o700 });
    const staging = join(transaction, "ingress-reload.json.server-setup-tmp");
    await writeFile(staging, "unfinished");
    assert.throws(
      () => runInstaller("resume"),
      /Recover the pending setup transaction/,
    );
    assert.deepEqual(
      await Promise.all([interrupted, guard].map((path) => readFile(path))),
      before,
    );
    assert.equal(await readFile(staging, "utf8"), "unfinished");
    await rm(staging);
    if (side === "before")
      await assert.rejects(lstat(marker), { code: "ENOENT" });
    else assert.equal(await readFile(marker, "utf8"), "1\n");
    const bootRoot = join(root, "restart");
    await mkdir(bootRoot);
    const restarted = {
      ...paths,
      directory: join(bootRoot, "mutation"),
      socketDirectory: join(bootRoot, "socket"),
    };
    await provisionHostMutationBoot({
      ...restarted,
      ready: await readHostMutationLayoutReady(
        join(dirname(marker), "layout-ready"),
        marker,
        paths.rootUid,
      ),
    });
    await verifyHostMutationLayout(restarted);
    let preparations = 0;
    const prepare = () => {
      preparations++;
      runInstaller("resume");
    };
    await ensureHostMutationReady(prepare, { ...paths, marker });
    assert.equal(preparations, 1);
    await assert.rejects(lstat(join(root, "host-policy-installer.json")), {
      code: "ENOENT",
    });
    assert.equal(await readFile(marker, "utf8"), "1\n");
    assert(sameInode(original, await lstat(protectedPath, { bigint: true })));
    assert.equal(
      await readFile(join(bootstrap, "mutation-lock.mjs"), "utf8"),
      await readFile(join(scripts, "mutation-lock.mjs"), "utf8"),
    );
    await rename(legacyPath, join(paths.socketDirectory, "previous.lock"));
    await writeFile(legacyPath, "", { mode: 0o440 });
    await assert.rejects(
      ensureHostMutationReady(prepare, { ...paths, marker }),
      /Invalid live host mutation layout/,
    );
  } finally {
    await held.release();
  }
} else if (action === "ingress") {
  const predecessor = "fd740415";
  const application = join(root, "predecessor");
  const appScripts = join(application, "deploy/scripts");
  const configuration = join(root, "etc");
  const transaction = join(configuration, "installation-transaction");
  const journal = join(transaction, "journal.json");
  const unit = "latex-renderer-ingress.service";
  await mkdir(appScripts, { recursive: true });
  await mkdir(transaction, { recursive: true });
  await symlink(application, join(root, "current"));
  await provisionHostMutationBoot({ ...paths, ready: true });
  const getent = join(root, "getent");
  const id = join(root, "id");
  await writeFile(
    getent,
    `#!/bin/sh\nprintf 'latex-renderer:x:${paths.gid}:\\n'\n`,
    { mode: 0o755 },
  );
  await writeFile(id, "#!/bin/sh\nprintf '1234\\n'\n", { mode: 0o755 });
  for (const name of [
    "server-setup-prepare.mjs",
    "server-setup-recovery.mjs",
    "server-install-transaction.mjs",
    "server-install-store.mjs",
    "setup-recovery-activation.mjs",
  ])
    await writeFile(
      join(appScripts, name),
      old(name, predecessor)
        .replaceAll("/etc/latex-renderer", configuration)
        .replaceAll("/run/latex-renderer", paths.socketDirectory)
        .replaceAll("/usr/bin/getent", getent)
        .replaceAll("/usr/bin/id", id),
    );
  await writeFile(
    join(appScripts, "mutation-lock.mjs"),
    old("mutation-lock.mjs", predecessor).replaceAll(
      "/run/latex-renderer",
      paths.socketDirectory,
    ),
  );
  await writeFile(
    journal,
    JSON.stringify({
      format: 1,
      id: "a".repeat(48),
      kind: "ingress",
      phase: "restoring-activation",
      before: { environment: "previous" },
      after: { environment: "candidate" },
      units: [unit],
    }),
  );
  // Use the predecessor transaction with private configuration and inert services.
  await writeFile(
    join(appScripts, "server-setup-initial-host.mjs"),
    `
    import assert from 'node:assert/strict';
    import { readFile, rm, writeFile } from 'node:fs/promises';
    import { recoverInstallation } from './server-install-transaction.mjs';
    import { acquireMutationLock } from './mutation-lock.mjs';
    const journal = ${JSON.stringify(journal)};
    export const supportsRecoveryRoot = true;
    export const controlledServerSetupRelease = () => ${JSON.stringify(application)};
    export const createInitialServerSetupHost = async (_, { recoveryRoot }) => ({
      async recover(beforeStart, activationOnly) {
        assert.equal(recoveryRoot, ${JSON.stringify(application)});
        const lock = await acquireMutationLock();
        try {
          return await recoverInstallation({
            journal: async () => JSON.parse(await readFile(journal, 'utf8')),
            assertCompatible() {},
            snapshotFiles: async () => ({ environment: 'previous' }),
            clear: () => rm(journal),
          }, {
            ownerState: async () => 'ours',
            validatePublished() {},
            start(name) { assert.equal(name, ${JSON.stringify(unit)}); },
            health: () => writeFile(journal + '.health', 'checked'),
            active: async () => true,
          }, beforeStart, activationOnly);
        } finally { await lock.release(); }
      },
    });
  `,
  );
  const { queueSetupRecoveryActivation } = await import(
    join(appScripts, "setup-recovery-activation.mjs")
  );
  let queued;
  queueSetupRecoveryActivation("ingress", (_program, argv) => {
    queued = argv;
  });
  const service = queued
    .find((arg) => arg.startsWith("--unit="))
    .slice("--unit=".length);
  const { prepareServerSetupMutationLock } = await import(
    join(appScripts, "server-setup-prepare.mjs")
  );
  await assert.rejects(
    prepareServerSetupMutationLock(),
    /directory is not prepared safely/,
  );
  await assert.rejects(
    async () =>
      execFileSync(
        process.execPath,
        [join(appScripts, "server-setup-recovery.mjs"), queued.at(-1)],
        { stdio: "pipe" },
      ),
    { status: 1 },
  );
  await lstat(journal);
  await stageHostMutationBoot(async (name, contents) => {
    if (name.startsWith(`${service}.service.d/`)) {
      assert.match(
        contents,
        /^ExecStart=.+privileged-runtime\.py host-boot finish$/m,
      );
      assert(
        !queued.some((arg) =>
          arg.startsWith("--setenv=LATEX_RENDERER_RECOVERY_RELEASE="),
        ),
      );
      await assert.rejects(
        selectedBootRelease("finish"),
        /missing selected release/,
      );
      await lstat(journal);
      // A retry with an explicit selection still completes the old journal.
      await recoverSelectedApplication(
        await readlink(join(root, "current")),
        true,
        { configuration, finish: true },
      );
    }
  });
  assert.equal(await readFile(journal + ".health", "utf8"), "checked");
  await assert.rejects(lstat(journal), { code: "ENOENT" });
  assert.equal(await readlink(join(root, "current")), application);
} else if (action === "boot") {
  // Extract the actual predecessor application. Rebase host I/O into the
  // fixture and keep the current pointer on this release for every restart.
  const application = join(root, "v1.7.2");
  const configuration = join(root, "etc");
  await mkdir(application);
  await mkdir(configuration);
  await symlink(application, join(root, "current"));
  const archive = execFileSync(
    "git",
    ["archive", "v1.7.2", "deploy", "packages/server-setup-core"],
    { maxBuffer: 64 * 1024 * 1024 },
  );
  execFileSync(
    "/usr/bin/tar",
    ["-xf", "-", "--no-same-owner", "-C", application],
    {
      input: archive,
    },
  );
  const appScripts = join(application, "deploy/scripts");
  for (const name of [
    "configure-authentication.mjs",
    "server-setup-recovery.mjs",
  ]) {
    await writeFile(
      join(appScripts, name),
      old(name).replaceAll("/etc/latex-renderer", configuration),
    );
  }
  const getent = join(root, "getent");
  const id = join(root, "id");
  await writeFile(
    getent,
    `#!/bin/sh\nprintf 'latex-renderer:x:${paths.gid}:\\n'\n`,
    { mode: 0o755 },
  );
  await writeFile(id, "#!/bin/sh\nprintf '1234\\n'\n", { mode: 0o755 });
  const legacyPrepare = old("server-setup-prepare.mjs")
    .replaceAll("/usr/bin/getent", getent)
    .replaceAll("/usr/bin/id", id);
  let steps = 0;
  await stageHostMutationBoot(async (name, contents) => {
    await mkdir(join(root, "units", dirname(name)), { recursive: true });
    await writeFile(join(root, "units", name), contents);
    const boot = join(root, `boot-${steps++}`);
    await mkdir(boot, { mode: 0o700 });
    const restarted = {
      ...paths,
      directory: join(boot, "mutation"),
      socketDirectory: join(boot, "socket"),
    };
    await provisionHostMutationBoot({ ...restarted, ready: false });
    await writeFile(
      join(appScripts, "server-setup-prepare.mjs"),
      legacyPrepare.replaceAll(
        "/run/latex-renderer",
        restarted.socketDirectory,
      ),
    );
    await recoverSelectedApplication(application, false, { configuration });
    assert.equal((await lstat(restarted.socketDirectory)).mode & 0o7777, 0o770);
  });
  assert(steps >= 6);
  await provisionHostMutationBoot({ ...paths, ready: true });
  await recoverSelectedApplication(application, true, { configuration });
  const primary = await openHostMutationLockForPath(
    paths.directory,
    paths.rootUid,
  );
  const held = await acquireMutationLockOnHandle(primary);
  try {
    const compat = await open(legacyPath, "r");
    await assert.rejects(acquireMutationLockOnHandle(compat), {
      code: "MUTATION_LOCK_BUSY",
    });
  } finally {
    await held.release();
  }
} else if (action === "identity") {
  await provisionHostMutationBoot({ ...paths, ready: false });
  await writeFile(legacyPath, "", { mode: 0o660 });
  const held = await acquireMutationLockOnHandle(await open(legacyPath, "r"));
  try {
    const identity = await heldMutationIdentity("self", held.fd);
    assert(identity);
    await rename(legacyPath, join(paths.socketDirectory, "previous.lock"));
    await writeFile(legacyPath, "", { mode: 0o660 });
    await assert.rejects(
      adoptLegacyMutationLock({
        ...paths,
        getHolder: () => heldMutationIdentity("self", held.fd),
      }),
      /differs from its live descriptor/,
    );
    await assert.rejects(lstat(join(paths.directory, "mutation.lock")), {
      code: "ENOENT",
    });
  } finally {
    await held.release();
  }
} else if (action === "account") {
  const initial = old("install-host.sh", "v1.2.2");
  assert.match(initial, /groupadd --system latex-renderer/);
  assert.doesNotMatch(initial, /useradd[^\n]*latex-renderer-update/);
  let account;
  let created = 0;
  const fixture = {
    lookup: () => account ?? null,
    create: () => {
      created++;
      account =
        "latex-renderer-update:x:301:302::/var/lib/latex-renderer/update-manager:/usr/sbin/nologin";
    },
  };
  assert.equal(ensureUpdaterAccount(302, fixture), 301);
  assert.equal(ensureUpdaterAccount(302, fixture), 301);
  assert.equal(created, 1);
  assert.throws(() => ensureUpdaterAccount(303, fixture), /account required/);
} else {
  throw new Error("Unknown host mutation fixture");
}
