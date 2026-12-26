import { spawnSync } from "node:child_process";
import {
  chmod,
  cp,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it as baseIt } from "vitest";
import {
  configureRuntimeRestore,
  installManagerTmpfiles,
  migrateManagerDirectory,
  validateManagerStateOverrides,
} from "../deploy/scripts/install-manager-tmpfiles.mjs";

const it = baseIt.skipIf(process.platform === "win32");
const roots: string[] = [];
const name = "latex-renderer-image-manager.conf";
const policy = () => readFile(`deploy/tmpfiles.d/${name}`, "utf8");
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "manager-tmpfiles-"));
  roots.push(root);
  const directory = join(root, "etc/tmpfiles.d");
  await mkdir(directory, { recursive: true, mode: 0o755 });
  return { root, directory, target: join(directory, name) };
}
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

it("replaces legacy policy completely before applying and is repeatable", async () => {
  const { directory, target } = await fixture();
  await writeFile(
    target,
    "d /var/lib/latex-renderer/update-manager/staging 0750 root root -\n",
  );
  const old = await lstat(target);
  let calls = 0;
  const apply = async (path: string) => {
    calls++;
    expect(path).toBe(target);
    expect(await readFile(path, "utf8")).toBe(await policy());
    expect((await lstat(path)).ino).not.toBe(old.ino);
    expect((await lstat(path)).mode & 0o777).toBe(0o644);
  };
  await installManagerTmpfiles(directory, apply);
  await installManagerTmpfiles(directory, async (path) => {
    calls++;
    expect(await readFile(path, "utf8")).toBe(await policy());
  });
  expect(calls).toBe(2);
  expect(await readdir(directory)).toEqual([name]);
});

it("installs on a fresh host even under umask 077", async () => {
  const { directory, target } = await fixture();
  const mask = process.umask(0o077);
  try {
    await installManagerTmpfiles(directory, () => undefined);
    expect((await lstat(target)).mode & 0o777).toBe(0o644);
  } finally {
    process.umask(mask);
  }
});

it("propagates OS apply failure, leaves a complete retryable policy, and cleans temporary files", async () => {
  const { directory, target } = await fixture();
  await expect(
    installManagerTmpfiles(directory, () => {
      throw new Error("tmpfiles failed");
    }),
  ).rejects.toThrow("tmpfiles failed");
  expect(await readFile(target, "utf8")).toBe(await policy());
  expect(await readdir(directory)).toEqual([name]);
  await installManagerTmpfiles(directory, () => undefined);
});

it.each(["symlink", "hardlink", "directory"])(
  "refuses an unexpected %s target without changing other data",
  async (kind) => {
    const { root, directory, target } = await fixture();
    const sentinel = join(root, "sentinel");
    await writeFile(sentinel, "keep");
    if (kind === "symlink") await symlink(sentinel, target);
    else if (kind === "hardlink") await link(sentinel, target);
    else await mkdir(target);
    let applied = false;
    await expect(
      installManagerTmpfiles(directory, () => {
        applied = true;
      }),
    ).rejects.toThrow("owned regular file");
    expect(applied).toBe(false);
    expect(await readFile(sentinel, "utf8")).toBe("keep");
    expect(await readdir(directory)).toEqual([name]);
  },
);

it("refuses a linked or writable policy directory", async () => {
  const { root, directory } = await fixture();
  const alias = join(root, "alias");
  await symlink(directory, alias);
  await expect(installManagerTmpfiles(alias, () => undefined)).rejects.toThrow(
    "trusted directory",
  );
  await chmod(directory, 0o777);
  await expect(
    installManagerTmpfiles(directory, () => undefined),
  ).rejects.toThrow("trusted directory");
  expect(await readdir(directory)).toEqual([]);
});

it("uses one policy on initial install and upgrades, before changing current", async () => {
  const invocation =
    '"$LATEX_RENDERER_DEPLOY_NODE" "$source_root/deploy/scripts/install-manager-tmpfiles.mjs"';
  for (const name of ["install-host", "prepare-host"]) {
    const script = await readFile(`deploy/scripts/${name}.sh`, "utf8");
    expect(script.split(invocation)).toHaveLength(2);
    expect(script).not.toContain("--clean");
    if (name === "prepare-host")
      expect(script.indexOf(invocation)).toBeLessThan(
        script.indexOf('ln -sfn "$release_root"'),
      );
  }
  const text = await policy();
  expect(text).not.toMatch(/^e .*\/update-manager(?:\/|\s)/m);
  const implementation = await readFile(
    "deploy/scripts/install-manager-tmpfiles.mjs",
    "utf8",
  );
  expect(implementation).toContain(
    '"/usr/bin/systemd-tmpfiles", ["--create", "--", path]',
  );
  expect(implementation).toContain("process.getuid() !== 0");
});

async function migrationFixture() {
  const { root } = await fixture();
  const lib = join(root, "var/lib");
  const shared = join(lib, "latex-renderer");
  const old = join(shared, "image-manager");
  const target = join(lib, "latex-renderer-image-manager");
  const hidden = join(root, "simulated-underlying-mount");
  await mkdir(join(old, "operations"), { recursive: true, mode: 0o750 });
  await chmod(shared, 0o2770);
  const uid = process.getuid?.() ?? 0,
    gid = process.getgid?.() ?? 0;
  const options = {
    verifyParent: async (parent: string) => {
      expect(parent).toBe(lib);
      expect((await lstat(parent)).mode & 0o022).toBe(0);
    },
    prepareAlias: () => {},
    activateAlias: async (path: string, previous: string) => {
      // Model the old directory hidden under a bind without requiring CAP_SYS_ADMIN.
      if ((await lstat(previous)).isSymbolicLink()) return;
      expect(await readFile(join(path, ".legacy-state-ready"), "utf8")).toBe(
        "",
      );
      await rename(previous, hidden);
      await symlink(path, previous);
    },
  };
  const check = (
    overrides: Partial<Parameters<typeof migrateManagerDirectory>[4]> = {},
  ) =>
    migrateManagerDirectory(target, old, uid, gid, {
      ...options,
      ...overrides,
    });
  return { root, shared, old, target, hidden, check };
}

it("publishes one protected store, so a rolled-back writer and a re-upgrade share state", async () => {
  const { old, target, shared, check } = await migrationFixture();
  const catalog = { advisories: [{ id: "LR-OLD" }] };
  const id = "imgop_migrated";
  const initial = {
    securityCatalog: {
      catalog,
      commit: "known-head",
      confirmedUntil: Date.now() + 60_000,
    },
    lastOperationId: id,
  };
  await writeFile(join(old, "state.json"), JSON.stringify(initial), {
    mode: 0o640,
  });
  await writeFile(join(old, "operations", `${id}.json`), "operator audit");
  await check();
  expect(
    await readFile(join(target, "state.json"), "utf8").then(JSON.parse),
  ).toEqual({
    ...initial,
    securityCatalog: { ...initial.securityCatalog, confirmedUntil: null },
  });
  expect((await lstat(target)).mode & 0o022).toBe(0);
  expect(await readFile(join(target, "operations", `${id}.json`), "utf8")).toBe(
    "operator audit",
  );
  const newer = {
    ...initial,
    desired: { normalAutoUpdateMode: "manual" },
    previous: { runtimeImageId: "rollback" },
  };
  await writeFile(join(old, "updated.json"), JSON.stringify(newer), {
    mode: 0o640,
  });
  await rename(join(old, "updated.json"), join(old, "state.json"));
  await check();
  expect(
    await readFile(join(target, "state.json"), "utf8").then(JSON.parse),
  ).toEqual(newer);
  expect((await lstat(shared)).mode & 0o7777).toBe(0o2770);
});

it("retries an interrupted copy from the live legacy store and copies mounted sources in place", async () => {
  const { old, target, hidden, check } = await migrationFixture();
  const original = await stat(old);
  await writeFile(join(old, "state.json"), '{"lastOperationId":"old"}', {
    mode: 0o640,
  });
  await expect(
    check({
      async copyDirectory(previous, stage) {
        await cp(previous, stage, { recursive: true });
        throw Object.assign(new Error("interrupted mounted copy"), {
          code: "EIO",
        });
      },
    }),
  ).rejects.toThrow("interrupted mounted copy");
  await expect(lstat(target)).rejects.toMatchObject({ code: "ENOENT" });
  await writeFile(join(old, "state.json"), '{"lastOperationId":"newer"}');
  await expect(
    check({
      activateAlias() {
        throw new Error("interrupted before compatibility mount");
      },
    }),
  ).rejects.toThrow("interrupted before compatibility mount");
  expect((await stat(old)).ino).toBe(original.ino);
  await check({
    copyDirectory() {
      throw new Error("complete store must not be copied again");
    },
  });
  expect((await stat(hidden)).ino).toBe(original.ino);
  expect(await readFile(join(target, "state.json"), "utf8")).toBe(
    '{"lastOperationId":"newer"}',
  );
  expect((await stat(old)).ino).toBe((await stat(target)).ino);
  const unit = await readFile(
    "deploy/systemd/latex-renderer-image-state-compatibility.service",
    "utf8",
  );
  expect(unit).toContain("Before=systemd-tmpfiles-setup.service");
  expect(unit).toContain("WantedBy=sysinit.target");
  expect(unit).toContain("mount --bind");
});

it("recovers the last configuration from two unmarked stores left by an earlier migration", async () => {
  const { old, target, check } = await migrationFixture();
  const configured = "sha256:" + "a".repeat(64);
  const beforeRollback = { current: { runtimeImageId: "old-image" } };
  const afterRollback = {
    current: { runtimeImageId: configured },
    desired: { normalAutoUpdateMode: "manual" },
  };
  await writeFile(join(old, "state.json"), JSON.stringify(afterRollback), {
    mode: 0o640,
  });
  await mkdir(target, { mode: 0o750 });
  await writeFile(join(target, "state.json"), JSON.stringify(beforeRollback), {
    mode: 0o640,
  });
  await check({ environment: { RENDERER_IMAGE: configured } });
  expect(
    await readFile(join(target, "state.json"), "utf8").then(JSON.parse),
  ).toEqual(afterRollback);
});

it("validates effective overrides before copying and maps the legacy override to the same store", async () => {
  const { root, old, target, check } = await migrationFixture();
  const environment = {
    IMAGE_MANAGER_STATE_ROOT: old,
    IMAGE_MANAGER_STATE_FILE: join(old, "state.json"),
  };
  await expect(
    check({
      environment: {
        ...environment,
        IMAGE_MANAGER_STATE_FILE: join(root, "other.json"),
      },
    }),
  ).rejects.toThrow("protected store");
  await expect(lstat(target)).rejects.toMatchObject({ code: "ENOENT" });
  expect(() =>
    validateManagerStateOverrides(
      { IMAGE_MANAGER_STATE_ROOT: root },
      target,
      old,
    ),
  ).toThrow("protected store");
  await check({ environment });
  await writeFile(
    environment.IMAGE_MANAGER_STATE_FILE,
    '{"legacyOverride":true}',
  );
  expect(await readFile(join(target, "state.json"), "utf8")).toBe(
    '{"legacyOverride":true}',
  );
});

it("refuses a replaced legacy directory and a writable checkpoint during migration", async () => {
  const { root, old, target, check } = await migrationFixture();
  await rm(old, { recursive: true });
  await symlink(root, old);
  await expect(check()).rejects.toThrow("Unsafe Image Manager directory");
  await rm(old);
  await mkdir(old, { mode: 0o750 });
  await writeFile(join(old, "state.json"), "{}");
  await chmod(join(old, "state.json"), 0o660);
  await expect(check()).rejects.toThrow("Unsafe Image Manager state");
  await expect(lstat(target)).rejects.toMatchObject({ code: "ENOENT" });
});

baseIt.skipIf(process.platform !== "linux")(
  "applies the real policy with systemd-tmpfiles in an isolated root, including a later OS pass",
  async () => {
    const { root, directory, target } = await fixture();
    const uid = process.getuid?.(),
      gid = process.getgid?.();
    // Isolated passwd/group map service names to the test user's IDs. No root,
    // real service accounts, host paths or running services are touched.
    await writeFile(
      join(root, "etc/passwd"),
      `fixture-root:x:${uid}:${gid}::/:/bin/false\nlatex-renderer-update:x:${uid}:${gid}::/:/bin/false\n`,
    );
    await writeFile(join(root, "etc/group"), `latex-renderer:x:${gid}:\n`);
    const staging = join(root, "var/lib/latex-renderer/update-manager/staging");
    await mkdir(staging, { recursive: true });
    await chmod(join(root, "var/lib"), 0o755);
    await chmod(staging, 0o750);
    await writeFile(join(staging, "in-progress"), "keep staged bytes");
    const apply = async () => {
      // systemd resolves the special name "root" to UID 0 regardless of the
      // isolated passwd file. Remap only that user field for this non-root test.
      const input = (await readFile(target, "utf8")).replace(
        /^([df] \S+ \S+) root /gm,
        "$1 fixture-root ",
      );
      const result = spawnSync(
        "systemd-tmpfiles",
        ["--root", root, "--create", "-"],
        { encoding: "utf8", input },
      );
      expect(result.error).toBeUndefined();
      expect(result.status, result.stderr).toBe(0);
    };
    await writeFile(target, "# obsolete host policy\n");
    await installManagerTmpfiles(directory, apply);
    await apply();
    const stateRoot = join(root, "var/lib/latex-renderer-image-manager");
    const manager = await lstat(stateRoot);
    expect(manager.uid).toBe(uid);
    expect(manager.gid).toBe(gid);
    expect(manager.mode & 0o7777).toBe(0o2750);
    expect((await lstat(join(root, "var/lib"))).mode & 0o022).toBe(0);
    expect(
      (await lstat(join(root, "var/lib/latex-renderer"))).mode & 0o7777,
    ).toBe(0o2770);
    const info = await lstat(staging);
    expect(info.mode & 0o777).toBe(0o700);
    expect(info.uid).toBe(uid);
    expect(await readFile(join(staging, "in-progress"), "utf8")).toBe(
      "keep staged bytes",
    );
  },
);

it("preserves the configured Runtime during v1.7.2 recovery and restores the guard on upgrade", async () => {
  const { root } = await fixture();
  const legacy = join(root, "v1.7.2");
  const scripts = join(legacy, "deploy/scripts");
  const units = join(root, "systemd");
  const managerUnit = "latex-renderer-image-manager.service";
  const refreshUnit = "latex-renderer-image-refresh.service";
  // These are the v1.7.2 files. Daily CI checks out only the tested commit.
  const tagged = (path: string) =>
    readFile(join("tests/fixtures/v1.7.2", path), "utf8");
  const [legacyUnit, legacyRefresh, legacyRestore] = await Promise.all([
    tagged(managerUnit),
    tagged(refreshUnit),
    tagged("restore-managed-runtime.sh"),
  ]);
  await mkdir(scripts, { recursive: true });
  await writeFile(join(scripts, "restore-managed-runtime.sh"), legacyRestore);
  expect(await configureRuntimeRestore(legacy, units, {})).toBe(false);
  const managerDropIn = join(units, managerUnit + ".d");
  const guardPath = join(managerDropIn, "preserve-runtime.conf");
  const guard = await readFile(guardPath, "utf8");
  const commands: string[] = [];
  for (const line of (legacyUnit + "\n" + guard).matchAll(
    /^ExecStartPre=(.*)$/gm,
  )) {
    if (line[1]) commands.push(line[1]);
    else commands.length = 0;
  }
  expect(legacyUnit).toContain(
    "ExecStartPre=/bin/sh deploy/scripts/restore-managed-runtime.sh",
  );
  expect(commands).toHaveLength(2);
  expect(commands[0]).toBe("/bin/sh deploy/scripts/wait-rootless-docker.sh");
  const command = commands[1];
  if (!command) throw new Error("Missing conditional restore command");
  const guardedRestore = (cwd: string) =>
    spawnSync("sh", ["-c", command], { cwd, encoding: "utf8" });
  expect(guardedRestore(legacy).status).toBe(0);
  // Exercise the tagged script's ordinary inventory restore in an isolated
  // host fixture. The effective downgraded unit above omits that call.
  const envPath = join(root, "renderer.env");
  const image = `sha256:${"1".repeat(64)}`;
  await writeFile(envPath, `RENDERER_IMAGE=${image}\n`);
  const inventory = join(root, "inventory");
  const oldRestore = spawnSync("sh", ["-s"], {
    input:
      `
id() { if [ "$#" = 1 ]; then echo 0; else echo 1000; fi; }
chown() { :; }
getent() { printf 'worker:x:1000:1000::%s:/bin/sh\n' "$TMPDIR"; }
runuser() {
  case "$*" in
    *"image inspect"*) return 0 ;;
    *"tlmgr info"*) printf 'amsmath\n' ;;
    *"fc-list"*) printf 'Noto Serif\n' ;;
    *) return 1 ;;
  esac
}
` +
      (await readFile(join(scripts, "restore-managed-runtime.sh"), "utf8"))
        .replaceAll("/usr/local/bin/node", JSON.stringify(process.execPath))
        .replaceAll("-o root -g latex-renderer ", ""),
    env: {
      ...process.env,
      TMPDIR: join(root, "restore-tmp"),
      IMAGE_MANAGER_STATE_ROOT: join(root, "legacy-state"),
      IMAGE_MANAGER_STATE_FILE: join(root, "legacy-state/state.json"),
      RENDERER_ENV_FILE: envPath,
      RENDERER_ENVIRONMENT_ROOT: inventory,
    },
    encoding: "utf8",
  });
  expect(oldRestore.status, oldRestore.stderr).toBe(0);
  expect(await readFile(join(inventory, "runtime-image.txt"), "utf8")).toBe(
    `${image}\n`,
  );
  expect(await readFile(envPath, "utf8")).toBe(`RENDERER_IMAGE=${image}\n`);
  expect(legacyRefresh).toContain(
    "ExecStart=/usr/local/bin/node deploy/scripts/run-image-refresh.mjs",
  );
  expect(
    await readFile(
      join(units, refreshUnit + ".d/preserve-runtime.conf"),
      "utf8",
    ),
  ).toContain(
    "ConditionPathExists=/opt/latex-renderer/current/deploy/scripts/security-advisories.mjs",
  );

  // A crash after switching current leaves both files installed. Run the
  // same manager pre-start command with the forward release selected.
  expect(
    await configureRuntimeRestore(legacy, units, {
      RENDERER_RUNTIME_MODE: "compact",
      WORKER_IDLE_ENABLED: "true",
    }),
  ).toBe(false);
  expect(await readFile(guardPath, "utf8")).toBe("[Service]\nExecStartPre=\n");

  const forward = join(root, "releases", "forward");
  const forwardScripts = join(forward, "deploy/scripts");
  await mkdir(forwardScripts, { recursive: true });
  await writeFile(join(forwardScripts, "security-advisories.mjs"), "");
  await writeFile(
    join(forwardScripts, "restore-managed-runtime.sh"),
    "printf '%s\\n' \"$@\"\n",
  );
  const activeRelease = join(root, "current");
  await symlink(forward, activeRelease);
  const resumed = guardedRestore(activeRelease);
  expect(resumed.status, resumed.stderr).toBe(0);
  expect(resumed.stdout.trim()).toBe("--cold");
  const forwardUnits = join(forward, "deploy/systemd");
  await mkdir(forwardUnits, { recursive: true });
  await writeFile(
    join(forwardUnits, managerUnit),
    await readFile(join("deploy/systemd", managerUnit)),
  );
  const deferred = guardedRestore(activeRelease);
  expect(deferred.status, deferred.stderr).toBe(0);
  expect(deferred.stdout.trim().split("\n")).toEqual([
    "--cold",
    "--defer-rebuild",
  ]);

  const deployment = await readFile(
    "deploy/scripts/deploy-production-release.sh",
    "utf8",
  );
  const prepare = deployment.indexOf(
    'sh "$tools_root/deploy/scripts/prepare-host.sh" "$release_id"',
  );
  expect(prepare).toBeGreaterThan(
    deployment.indexOf('--configure-runtime-restore "$source_root"'),
  );
  const migration = "--configure-runtime-restore /opt/latex-renderer/current";
  expect(deployment.indexOf(migration)).toBeLessThan(prepare);
  // A first upgrade from a legacy release has no guard yet; install it
  // before preparation so a failed preparation cannot restart the legacy
  // manager without it.
  const firstGuard = deployment.lastIndexOf(
    "\n  if [",
    deployment.indexOf(migration),
  );
  expect(deployment.slice(firstGuard, deployment.indexOf(migration))).toBe(
    '\n  if [ ! -f /opt/latex-renderer/current/deploy/scripts/security-advisories.mjs ]; then\n    "$LATEX_RENDERER_DEPLOY_NODE" "$runtime_policy_root/deploy/scripts/install-manager-tmpfiles.mjs" \\\n      ',
  );
  expect(prepare).toBeLessThan(deployment.lastIndexOf(migration));
  const updater = join(root, "updater-slot");
  const updaterScripts = join(updater, "deploy/scripts");
  const imagePolicyPath = join(updaterScripts, "image-update-policy.mjs");
  await mkdir(updaterScripts, { recursive: true });
  await writeFile(imagePolicyPath, "");
  await writeFile(join(forwardScripts, "install-manager-tmpfiles.mjs"), "");
  const beforePrepare = deployment
    .slice(
      deployment.indexOf('image_policy_tool="$tools_root'),
      deployment.indexOf(
        'LATEX_RENDERER_DIRECT_MUTATION_LOCK="$direct_mutation_lock"',
      ),
    )
    .replaceAll("/opt/latex-renderer", root)
    .replaceAll('"$LATEX_RENDERER_DEPLOY_NODE"', "node");
  const serviceControl = join(root, "service-control.mjs");
  await writeFile(
    serviceControl,
    `
import { controlServices } from ${JSON.stringify(new URL("../deploy/scripts/http-services.mjs", import.meta.url).href)};
const installed = new Set(process.env.installed_units.split(","));
const [action, ...units] = process.argv.slice(2);
function run(action, ...args) {
  const unit = args.at(-1);
  if (action === "show")
    return "LoadState=" + (installed.has(unit) ? "loaded" : "not-found");
  if (action !== "stop") throw new Error("Unexpected service operation");
  console.error("stop " + unit);
  if (!installed.has(unit) || unit === process.env.failing_unit)
    throw new Error("Service stop failed for " + unit);
  return "";
}
controlServices(action, units, { run, enabledFor: () => false });
`,
  );
  const runDeployment = (installed: string[], failing = "") =>
    spawnSync("sh", ["-s"], {
      input: `set -eu
node() { printf '%s\n' "$*"; }
http_control() { "$node_binary" "$service_control" "$@"; }
record_phase() { :; }
${beforePrepare}
`,
      env: {
        ...process.env,
        source_root: forward,
        tools_root: updater,
        environment_file: envPath,
        node_binary: process.execPath,
        service_control: serviceControl,
        installed_units: installed.join(","),
        failing_unit: failing,
      },
      encoding: "utf8",
    });
  const worker = "latex-renderer-worker.service",
    listener = "latex-renderer-worker.socket";
  const imagePolicy = `${imagePolicyPath} --prepare-deployment ${envPath}`;
  for (const installed of [[], [listener]]) {
    const forwardDeployment = runDeployment(installed);
    expect(forwardDeployment.status, forwardDeployment.stderr).toBe(0);
    expect(forwardDeployment.stdout.trim()).toBe(imagePolicy);
    expect(
      new Set(forwardDeployment.stderr.match(/^stop .*$/gm) ?? []),
    ).toEqual(new Set(installed.map((unit) => `stop ${unit}`)));
  }
  for (const failing of [worker, listener]) {
    const forwardDeployment = runDeployment([worker, listener], failing);
    expect(forwardDeployment.status).toBe(1);
    expect(forwardDeployment.stderr).toContain(
      `Service stop failed for ${failing}`,
    );
    expect(forwardDeployment.stderr.match(/^stop .*$/gm)?.at(-1)).toBe(
      `stop ${failing}`,
    );
    expect(forwardDeployment.stdout.trim()).toBe(imagePolicy);
  }
  const start = deployment.indexOf(
    'if [ "$runtime_restore" = gated ] || [ "$runtime_mode" = compact ]',
  );
  const end = deployment.indexOf(
    "\nhttp_control enable latex-renderer-image-manager.service",
    start,
  );
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  const direct = spawnSync("sh", ["-s"], {
    input: `set -eu
sh() {
  case "$1" in */wait-rootless-docker.sh) return 0 ;; esac
  printf 'unexpected legacy restore invocation\\n' >&2
  return 1
}
${deployment.slice(start, end)}
`,
    env: {
      ...process.env,
      source_root: legacy,
      runtime_mode: "classic",
      runtime_restore: "preserve",
      parent_mutation_lock: "application-update",
    },
    encoding: "utf8",
  });
  expect(direct.status, direct.stderr).toBe(0);
  expect(direct.stdout).toContain("Preserving the configured TeX Runtime");

  const runtimePreparation = deployment
    .slice(start, end)
    .replaceAll(
      '"$LATEX_RENDERER_DEPLOY_NODE"',
      JSON.stringify(process.execPath),
    );
  const unconfigured = join(root, "unconfigured.env");
  await writeFile(unconfigured, `RENDERER_IMAGE=sha256:${"0".repeat(64)}\n`);
  for (const [directLock, environment, flags] of [
    ["false", envPath, ["--defer-rebuild", "--reconcile-legacy"]],
    ["true", envPath, ["--defer-rebuild", "--reconcile-legacy"]],
    ["true", unconfigured, ["--bootstrap-initial-runtime"]],
  ] as const) {
    const deploymentRestore = spawnSync("sh", ["-s"], {
      input: `set -eu
sh() {
  case "$1" in
    */wait-rootless-docker.sh) return 0 ;;
    */restore-managed-runtime.sh)
      shift
      printf '%s\n' "$LATEX_RENDERER_RESTORE_LOCK_HELD" "$@"
      ;;
    *) return 1 ;;
  esac
}
${runtimePreparation}
`,
      env: {
        ...process.env,
        source_root: forward,
        runtime_mode: "classic",
        runtime_restore: "gated",
        parent_mutation_lock: directLock === "true" ? "" : "application-update",
        direct_mutation_lock: directLock,
        environment_file: environment,
      },
      encoding: "utf8",
    });
    expect(deploymentRestore.status, deploymentRestore.stderr).toBe(0);
    expect(deploymentRestore.stdout.trim().split("\n")).toEqual([
      "1",
      "--deployment-node",
      process.execPath,
      "--cold",
      ...flags,
    ]);
  }

  const compatibility = await readFile(
    join(managerDropIn, "state-compatibility.conf"),
    "utf8",
  );
  expect(legacyUnit).toContain("ProtectSystem=strict");
  const writable = [
    ...(legacyUnit + "\n" + compatibility).matchAll(/^ReadWritePaths=(.*)$/gm),
  ].flatMap((line) => line[1]?.split(" ") ?? []);
  const canonical = "/var/lib/latex-renderer-image-manager";
  const previous = "/var/lib/latex-renderer/image-manager";
  for (const stateRoot of [undefined, canonical, previous]) {
    for (const stateFile of [
      undefined,
      `${canonical}/state.json`,
      `${previous}/state.json`,
    ]) {
      validateManagerStateOverrides({
        IMAGE_MANAGER_STATE_ROOT: stateRoot,
        IMAGE_MANAGER_STATE_FILE: stateFile,
      });
      for (const path of [
        stateRoot ?? previous,
        stateFile ?? `${stateRoot ?? previous}/state.json`,
      ])
        expect(
          writable.some((dir) => path === dir || path.startsWith(dir + "/")),
        ).toBe(true);
    }
  }
  expect(compatibility).toContain(
    "After=latex-renderer-image-state-compatibility.service",
  );
  expect(await configureRuntimeRestore(process.cwd(), units)).toBe(true);
  await expect(readFile(guardPath)).rejects.toMatchObject({ code: "ENOENT" });
  expect(
    await readFile(join(managerDropIn, "state-compatibility.conf"), "utf8"),
  ).toBe(compatibility);
});
