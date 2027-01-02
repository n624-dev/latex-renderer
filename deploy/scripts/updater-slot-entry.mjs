import { deflateSync } from "node:zlib";
import { createHash, randomUUID } from "node:crypto";
import childProcess from "node:child_process";
import {
  closeSync,
  constants,
  fstatSync,
  readFileSync,
  readlinkSync,
} from "node:fs";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const host = "/opt/latex-renderer";
const systemPath = "/usr/bin:/usr/sbin:/bin:/sbin";

async function sealedDirectory(path, uid) {
  const info = await fs.lstat(path);
  if (
    !info.isDirectory() ||
    info.uid !== uid ||
    info.mode & 0o022 ||
    (await fs.realpath(path)) !== path
  )
    throw new Error("Expected a sealed generation lock directory");
}

// flock operates on the parent's open file description. Keep that handle
// through rename, removal and any durable collection checkpoint.
export async function tryCollectionLock(path, app = host, uid = 0) {
  if (app === host) {
    await sealedDirectory("/", uid);
    await sealedDirectory("/opt", uid);
  }
  await sealedDirectory(app, uid);
  const directory = join(app, "generation-locks");
  try {
    await fs.mkdir(directory, { mode: 0o755 });
    await fs.chmod(directory, 0o755);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  await sealedDirectory(directory, uid);
  const file = join(
    directory,
    createHash("sha256").update(path).digest("hex") + ".lock",
  );
  const flags =
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  let handle;
  try {
    try {
      handle = await fs.open(
        file,
        flags | constants.O_CREAT | constants.O_EXCL,
        0o600,
      );
    } catch (error) {
      // A never-started slot may have no pin yet. Defer its collection
      // if allocating the lock would prevent transport recovery.
      if (error.code === "ENOSPC") return null;
      if (error.code !== "EEXIST") throw error;
      handle = await fs.open(file, flags);
    }
    const info = await handle.stat();
    if (
      !info.isFile() ||
      info.nlink !== 1 ||
      info.uid !== uid ||
      info.mode & 0o022
    )
      throw new Error("Expected a dedicated generation lock");
    await handle.chmod(0o600);
    const result = childProcess.spawnSync(
      "/usr/bin/flock",
      ["--exclusive", "--nonblock", "--conflict-exit-code", "75", "3"],
      {
        stdio: ["ignore", "ignore", "ignore", handle.fd],
        env: { PATH: systemPath },
      },
    );
    if (result.status === 0) return handle;
    if (result.status !== 75)
      throw result.error ?? new Error("Cannot lock generation");
    await handle.close();
    return null;
  } catch (error) {
    await handle?.close();
    throw error;
  }
}

// The installed policy coordinates collection by published bootstrap and
// runtime modules that predate generation locks.
export function coordinateCollection(parent, app = host, uid = 0) {
  const remove = fs.rm;
  fs.rm = async (path, options) => {
    if (
      typeof path !== "string" ||
      dirname(path) !== parent ||
      path.startsWith(parent + "/.runtime-")
    )
      return remove(path, options);
    const lock = await tryCollectionLock(path, app, uid);
    if (!lock) return;
    try {
      return await remove(path, options);
    } finally {
      await lock.close();
    }
  };
  syncBuiltinESMExports();
}

async function startSlot(action, app, libexec, sources) {
  if (
    (action !== "points" && process.argv.length !== 3) ||
    process.argv[2] !== action ||
    (action !== "controller") !== (process.getuid() === 0)
  )
    throw new Error("Invalid Updater entry identity");
  const { UpdaterSlots } = await import(
    pathToFileURL(join(app, "updater/bootstrap-v1/updater-slots.mjs"))
  );
  const slots = new UpdaterSlots(join(app, "updater"), 0);
  const state = await slots.state();
  if (state.current !== process.env.LATEX_RENDERER_UPDATER_SLOT)
    throw new Error("Updater selection changed before startup");
  if (action === "rollback" && state.pending)
    throw new Error("Pending Updater activation");
  const { root, envelope } = await slots.verify(state.current);
  const name = {
    controller: "update-manager",
    helper: "update-manager-helper",
    points: "update-recovery-host",
    rollback: "install-updater",
  }[action];
  const relative = "deploy/scripts/" + name + ".mjs";
  if (
    action === "points" &&
    process.argv[3] === "gc" &&
    !envelope.files["deploy/scripts/updater-slot-entry.mjs"]
  ) {
    console.log(
      "Recovery GC deferred until the active Updater supports generation locks",
    );
    return;
  }
  if (!envelope.files[relative])
    throw new Error("Install an Updater supporting the requested operation");
  const entry = join(root, relative);
  // Match the verified envelope to the bytes the loader will actually use.
  const prefix = pathToFileURL(root + "/").href;
  for (const [url, bytes] of sources) {
    if (!url.startsWith(prefix) || url === prefix + "envelope.json") continue;
    if (
      envelope.files[url.slice(prefix.length)]?.sha256 !==
      createHash("sha256").update(bytes).digest("hex")
    )
      throw new Error("Expected a verified Updater module");
  }
  if (action === "controller") {
    const { updaterSocketCapable } = await import(
      pathToFileURL(join(libexec, "latex-renderer-updater-transport.mjs"))
    );
    if (!(await updaterSocketCapable(root))) {
      if (
        process.env.LISTEN_PID === String(process.pid) &&
        process.env.LISTEN_FDS === "1"
      )
        closeSync(3);
      for (const key of [
        "LISTEN_PID",
        "LISTEN_FDS",
        "LISTEN_FDNAMES",
        "LISTEN_PIDFDID",
      ])
        delete process.env[key];
    }
  }
  process.chdir(root);
  process.argv.splice(1, 2, entry);
  if (action === "rollback") process.argv.push("--application-rollback");
  await import(pathToFileURL(entry));
}

function deny() {
  throw new Error("Expected a supported host command and arguments");
}

function same(args, expected) {
  return (
    args.length === expected.length &&
    expected.every((value, i) => value === args[i])
  );
}

const account = /^[a-z_][a-z0-9_-]{0,31}$/;
const manager = "latex-renderer-update-manager.service";
const listener = "latex-renderer-update-manager.socket";
const managerPid = ["show", manager, "--property=MainPID", "--value"];
const mutation = "/run/latex-renderer-mutation/mutation.lock";
const compatibility = "/run/latex-renderer/mutation.lock";

// The first application upgrade can still use a backup unit without the
// reader dependency. Carry the fixed reader in the verified slot itself.
// Finish the query before signalling readiness so checkpoints can proceed.
// EOF also releases the connection if the helper exits on a signal.
export const backupReaderArgs = Object.freeze([
  "-I",
  "-B",
  "-S",
  "-c",
  `
import os, sqlite3, sys
os.umask(0o007)
db = sqlite3.connect("file:" + sys.argv[1] + "?mode=ro", uri=True, timeout=30)
db.execute("PRAGMA schema_version").fetchall()
os.write(1, b"1")
os.read(0, 1)
`,
  "/var/lib/latex-renderer/renderer.sqlite3",
]);

function systemctl(action, operation, args) {
  const matches = (...forms) => forms.some((form) => same(args, form));
  const [verb, unit] = args;
  const target = args.at(-1);
  const helper = action === "helper";
  const quiesce = helper || (action === "points" && operation === "create");
  const restore = action === "points" && operation === "acknowledge";
  const http =
    /^latex-renderer-(?:api|internal-api|admin-api|admin-web|web|remote-mcp|worker|standalone-gateway)\.(?:service|socket)$/;
  const writer =
    /^latex-renderer-(?:lan-https|lan-renew|lan-authority|ingress)\.service$/;
  const timer =
    /^latex-renderer-(?:backup|cleanup|audit-export|update-refresh|image-refresh|image-operation-watchdog|worker-reconcile|engine-idle|image-log-cleanup|lan-renew)\.timer$/;
  const status = "latex-renderer-status.socket";
  const details = [
    "show",
    "--no-pager",
    "--property=LoadState,ActiveState,SubState,Result,UnitFileState,MainPID",
    target,
  ];

  if (action === "backup" && operation === "request") {
    if (
      matches(
        [
          "show",
          "--property=ActiveState,Result,InvocationID,OnSuccess",
          "latex-renderer-backup.service",
        ],
        [
          "show",
          "--timestamp=us",
          "--property=ActiveState,Result,InvocationID,InactiveExitTimestamp,LoadState",
          "latex-renderer-backup-verify.service",
        ],
      )
    )
      return;
    if (
      matches([
        "show",
        "--property=LoadState,UnitFileState,ActiveState,NextElapseUSecRealtime",
        "latex-renderer-backup.timer",
      ])
    )
      return;
    if (
      /^latex-renderer-backup(?:-verify)?\.service$/.test(target) &&
      matches(
        ["--no-block", "start", target],
        ["show", "--property=ActiveState,Result", target],
        ["show", "--property=ActiveState,Result,InvocationID", target],
      )
    )
      return;
  }
  if (
    ["install", "helper"].includes(action) &&
    matches(["daemon-reload"], managerPid)
  )
    return;
  if (
    ["activate", "activation", "resume", "bootstrap"].includes(action) &&
    matches(["stop", manager], ["start", manager])
  )
    return;
  if (
    ["activate", "resume", "bootstrap"].includes(action) &&
    matches(managerPid)
  )
    return;
  if (
    action === "bootstrap" &&
    matches(["daemon-reload"], ["kill", "--signal=KILL", manager])
  )
    return;
  if (action === "activation" && matches(["stop", listener])) return;
  if (
    ["prepare", "resume"].includes(action) &&
    matches(["disable", "--now", listener], ["enable", manager])
  )
    return;
  if (
    action === "resume" &&
    matches(
      ["disable", manager],
      ["enable", listener],
      ["start", "--no-block", listener],
    )
  )
    return;

  if (
    quiesce &&
    matches(
      ["daemon-reload"],
      [
        "show",
        "--property=ActiveState,UnitFileState",
        "latex-renderer-public-mcp-agent.service",
      ],
    )
  )
    return;
  if (quiesce || restore) {
    if (http.test(target) && matches(details)) return;
    if (
      http.test(target) ||
      writer.test(target) ||
      timer.test(target) ||
      target === status
    ) {
      if (matches(["start", target])) return;
      // Restoring a classic HTTP service can first stop its listener.
      if (
        (quiesce || (http.test(target) && target.endsWith(".socket"))) &&
        matches(["stop", target])
      )
        return;
      if (
        quiesce &&
        !http.test(target) &&
        matches(["show", "--property=ActiveState", target])
      )
        return;
    }
    if (
      quiesce &&
      /^latex-renderer-(?:backup|cleanup|audit-export)\.service$/.test(
        target,
      ) &&
      matches(["show", "--property=ActiveState", "--property=Job", target])
    )
      return;
  }
  if (helper) {
    if (matches(["restart", "latex-renderer-backup.service"])) return;
    if (
      /^lr-build-[a-f0-9]{22}\.service$/.test(target) &&
      matches(
        ["list-jobs", "--no-legend", "--no-pager", target],
        ["list-units", "--all", "--no-legend", "--no-pager", "--plain", target],
      )
    )
      return;
    if (
      /^latex-renderer-(?:engine-idle|worker-reconcile)\.timer$/.test(target) &&
      matches(details, ["disable", "--now", target])
    )
      return;
    if (
      target === status ||
      http.test(target) ||
      /^latex-renderer-(?:image|update)-manager\.(?:service|socket)$/.test(
        target,
      )
    ) {
      if (matches(["disable", target])) return;
      if (
        (target === status || target.endsWith(".service")) &&
        matches(["enable", target])
      )
        return;
      if ((target === status || target.endsWith(".socket")) && matches(details))
        return;
      if (
        target !== status &&
        args.length === 2 &&
        unit.endsWith(".socket") &&
        ["is-enabled", "stop"].includes(verb)
      )
        return;
    }
  }
  deny();
}

const absolute = (path) =>
  typeof path === "string" &&
  path.startsWith("/") &&
  !path.split("/").includes("..");

function githubArgs(args) {
  if (
    same(args, ["--version"]) ||
    same(args, ["attestation", "verify", "--help"])
  )
    return true;
  const bundle = args[3] === "--bundle" ? ["--bundle", args[4]] : [];
  const ref = args.at(-6),
    digest = args.at(-4);
  return (
    absolute(args[2]) &&
    (!bundle.length || absolute(bundle[1])) &&
    /^refs\/tags\/v[0-9][a-zA-Z0-9.-]*$/.test(ref) &&
    /^[a-f0-9]{40}$/.test(digest) &&
    same(args, [
      "attestation",
      "verify",
      args[2],
      ...bundle,
      "--repo",
      "n624-dev/latex-renderer",
      "--signer-workflow",
      "n624-dev/latex-renderer/.github/workflows/server-release.yml",
      "--source-ref",
      ref,
      "--source-digest",
      digest,
      "--predicate-type",
      "https://slsa.dev/provenance/v1",
      "--deny-self-hosted-runners",
    ])
  );
}

function checkHelper(file, args, app) {
  const [first, second, third] = args;
  const stage = app + "/update-staging/";
  const within = (value) => absolute(value) && value.startsWith(stage);
  switch (file) {
    case "/usr/bin/busctl":
      if (
        first === "--system" &&
        second === "--json=short" &&
        third === "get-property" &&
        args[3] === "org.freedesktop.systemd1" &&
        args[4] ===
          "/org/freedesktop/systemd1/unit/latex_2drenderer_2dupdate_2dmanager_2eservice" &&
        args[5] === "org.freedesktop.systemd1.Service" &&
        ["EnvironmentFiles", "Environment", "UnsetEnvironment"].includes(
          args[6],
        ) &&
        args.length === 7
      )
        return;
      break;
    case "/usr/bin/openssl": {
      const directory = dirname(
        (second === "-verify" ? args[6] : args[7]) ?? "",
      );
      if (
        !within(directory) ||
        !/\/mcpb-signing-[A-Za-z0-9]{6}$/.test(directory)
      )
        deny();
      const zip = join(directory, "bundle.zip"),
        der = join(directory, "signature.der");
      const certificate = join(directory, "certificate.pem");
      if (
        same(args, [
          "cms",
          "-sign",
          "-binary",
          "-md",
          "sha256",
          "-nosmimecap",
          "-in",
          zip,
          "-signer",
          certificate,
          "-inkey",
          join(directory, "key.pem"),
          "-passin",
          "pass:",
          "-outform",
          "DER",
          "-out",
          der,
        ]) ||
        same(args, [
          "cms",
          "-verify",
          "-binary",
          "-inform",
          "DER",
          "-in",
          der,
          "-content",
          zip,
          "-noverify",
          "-nointern",
          "-certfile",
          certificate,
          "-signer",
          join(directory, "verified-signer.pem"),
        ])
      )
        return;
      break;
    }
    case "/usr/bin/chown":
      if (
        first === "-hR" &&
        /^\d+:\d+$/.test(second) &&
        within(third) &&
        args.length === 3
      )
        return;
      if (/^0:\d+$/.test(first) && within(second) && args.length === 2) return;
      break;
    case "/usr/bin/chmod":
      if (
        first === "-R" &&
        second === "u=rwX,g=rX,o=" &&
        within(third) &&
        args.length === 3
      )
        return;
      break;
    case "/usr/bin/rsync":
      if (
        first === "-a" &&
        within(args.at(-1)) &&
        args.at(-2).startsWith("/") &&
        args
          .slice(1, -2)
          .every((arg) =>
            /^--(?:no-owner|no-group|no-devices|no-specials|chmod=D700,Fu-s,Fg-s|ignore-existing|prune-empty-dirs|(?:include|exclude)=[/.*a-z_-]+)$/.test(
              arg,
            ),
          )
      )
        return;
      break;
    case "/bin/sh":
      if (
        args.length === 2 &&
        within(first) &&
        /^(?:privileged(?:-rollback)?|bootstrap)-[A-Za-z0-9]{6}\/assembly\/deploy\/scripts\/deploy-production-release\.sh$/.test(
          first.slice(stage.length),
        ) &&
        /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(second)
      )
        return;
      break;
    case "/usr/bin/age":
      if (
        args.length === 4 &&
        absolute(args[3]) &&
        ((first === "-R" && absolute(second) && third === "-o") ||
          (first === "-d" && second === "-i" && absolute(third)))
      )
        return;
      break;
    case "/usr/bin/tar":
      if (absolute(second) && same(args, ["-C", second, "-cf", "-", "."]))
        return;
      if (
        absolute(args[6]) &&
        same(args, [
          "--ignore-zeros",
          "--warning=alone-zero-block",
          "--warning=missing-zero-blocks",
          "--no-same-owner",
          "--no-same-permissions",
          "-C",
          args[6],
          "-xf",
          "-",
        ])
      )
        return;
      break;
    case "/usr/sbin/runuser":
      if (
        args.length === 5 &&
        first === "-u" &&
        second === "latex-renderer" &&
        third === "--" &&
        args[3] === process.execPath &&
        process.env.LATEX_RENDERER_UPDATER_RELEASE &&
        args[4] ===
          join(
            process.env.LATEX_RENDERER_UPDATER_RELEASE,
            "deploy/scripts/reclaim-zip-intake.mjs",
          )
      )
        return;
      break;
    case "/usr/bin/systemd-run": {
      if (
        /^--unit=latex-renderer-update-manager-restart-\d+$/.test(args[3]) &&
        same(args, [
          "--quiet",
          "--collect",
          "--on-active=3s",
          args[3],
          "/usr/bin/systemctl",
          "restart",
          "latex-renderer-update-manager.service",
        ])
      )
        return;
      break;
    }
  }
  deny();
}

// Pair every service command, including bootstrap-v1's own rollback, with
// the selected listener. An enabled listener may already be stopped on retry.
export function manualTransport(run) {
  const state = (key) =>
    run("show", listener, "--property=" + key, "--value").trim();
  const listening = () => state("ActiveState") === "active";
  const transport = (verb, attempts = 3) => {
    if (verb === "stop") run("stop", listener);
    else if (transport.compact && !listening()) {
      // A running controller must pass authenticated admission before any stop.
      if (run(...managerPid).trim() !== "0") return;
      run("start", listener);
    }
    const result = run(verb, manager);
    if (listening() === (transport.compact && verb === "start")) return result;
    // Starting another unit can reopen the listener between the two stops. The
    // caller holds the host mutation lock, so a woken controller has no operation.
    if (verb === "stop" && attempts > 1) return transport(verb, attempts - 1);
    throw new Error("Check the Update Manager socket transport");
  };
  transport.listening = listening;
  transport.compact =
    listening() ||
    ["enabled", "enabled-runtime"].includes(state("UnitFileState"));
  return transport;
}

// Pin the same sources the isolated loader validated, including its Python
// entry. A package replacement can happen at any time during cutover.
async function recoveryCommands(slots, hooks, unset, sources, execute) {
  const directory = join(slots.root, "bootstrap-recovery");
  const prefix = pathToFileURL(
    "/usr/lib/n624-latex/server/deploy/scripts/",
  ).href;
  const files = [...sources.keys()]
    .filter(
      (url) =>
        url.startsWith(prefix) &&
        /^(?:[\w-]+\.mjs|privileged-runtime\.py|prepare-legacy-upgrade\.py)$/.test(
          url.slice(prefix.length),
        ),
    )
    .sort();
  await fs.mkdir(directory, { mode: 0o700 });
  if (
    !files.includes(prefix + "privileged-runtime.py") ||
    !files.includes(prefix + "upgrade-updater.mjs")
  )
    throw new Error("Check the installed Updater recovery entry");
  const digest = createHash("sha256");
  for (const url of files) {
    const name = url.slice(prefix.length);
    const data = sources.get(url);
    digest.update(name).update(createHash("sha256").update(data).digest());
    await slots.atomic(join(directory, name), data, 0o600);
  }
  // The independent job waits for admission. On boot, prepare the lock
  // with the retained entry first, then reconcile before normal provision.
  const verify = `import hashlib, os, stat, subprocess, sys, time
from pathlib import Path
root = Path("${directory}")
entry = root / "privileged-runtime.py"
journal = root.parent / "host-policy-bootstrap.json"
boot = sys.argv[1] == "boot"
if boot and not journal.exists():
    for hook in reversed(${JSON.stringify(hooks)}): Path(hook).unlink(missing_ok=True)
    sys.exit(0)
def run(*args):
    digest = hashlib.sha256()
    def checked(name, parent, directory=False):
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
        info = os.fstat(fd)
        if info.st_uid or info.st_mode & 0o022: raise ValueError(name)
        if directory:
            if not stat.S_ISDIR(info.st_mode): raise ValueError(name)
        elif not stat.S_ISREG(info.st_mode) or info.st_nlink != 1: raise ValueError(name)
        return fd
    parent = None
    for name in root.parts:
        child = checked(name, parent, True)
        if parent is not None: os.close(parent)
        parent = child
    for name in sorted(os.listdir(parent)):
        with os.fdopen(checked(name, parent), "rb") as source:
            digest.update(name.encode())
            digest.update(hashlib.sha256(source.read()).digest())
    if not boot:
        if not os.path.samestat(os.fstat(parent), generation): sys.exit(0)
        os.fchdir(parent)
    os.close(parent)
    if digest.hexdigest() != "${digest.digest("hex")}": raise ValueError(root)
    subprocess.run(["/usr/bin/python3","-I","-B","-S",entry,*args], check=True, timeout=300)
generation = None
if not boot:
    try: generation = root.stat()
    except FileNotFoundError: sys.exit(0)
for delay in ((0,) if boot else (0, 5, 20, 60)):
    time.sleep(delay)
    if not root.exists() and not journal.exists(): sys.exit(0)
    try:
        if boot: run("host-boot", "provision")
        run("bootstrap-boot" if boot else "bootstrap-resume")
        sys.exit(0)
    except Exception as error:
        print(error, file=sys.stderr)
sys.exit("Check host requirements and run sudo /usr/bin/n624-latex server updater-bootstrap recover")
`;
  const python = ["/usr/bin/python3", "-I", "-B", "-S", "-c", verify];
  const resume = [
    "--collect",
    "--no-block",
    "--unit=latex-renderer-updater-bootstrap-" + randomUUID(),
    "--property=After=latex-renderer-host-mutation.service",
    "--property=" + unset,
    ...python,
    "resume",
  ];
  execute("/usr/bin/systemd-run", resume, {
    timeout: 10000,
    env: { PATH: systemPath },
  });
  const command = (args) => args.map((arg) => JSON.stringify(arg)).join(" ");
  return `[Service]
TimeoutStartSec=5min
ExecStartPre=${command([...python, "boot"])}
ExecStartPost=-/usr/bin/systemd-run ${command(resume)}
`;
}

export async function installDispatch(action, app, libexec, sources, manifest) {
  if (action === "legacy-refresh") {
    coordinateCollection(join(app, "host-runtime"), app);
    return;
  }
  const rollback = action === "rollback";
  if (rollback) action = "install";
  // Capture the validated verb before startSlot rewrites argv for the entry.
  const operation = process.argv[action === "points" ? 3 : 2];
  const slot = ["controller", "helper", "points"].includes(action);
  const bootstrap =
    action === "bootstrap" || action === "activate" || action === "recover";
  if (bootstrap) coordinateCollection(join(app, "updater/slots"), app);
  const guard = join(libexec, "privileged-runtime.py");
  const { ChildProcess, execFileSync, spawnSync } = childProcess;
  const original = ChildProcess.prototype.spawn;
  const transport =
    action === "bootstrap" &&
    manualTransport((...args) =>
      execFileSync("/usr/bin/systemctl", args, {
        encoding: "utf8",
        timeout: 120_000,
        env: { PATH: systemPath },
      }),
    );
  if (transport) {
    // Read controller records as their owner using the pinned preflight reader.
    const readState = (action, input) => {
      const preflight = sources.get(
        new globalThis.URL("./prepare-legacy-upgrade.py", import.meta.url).href,
      );
      return (
        preflight &&
        spawnSync(
          "/usr/sbin/runuser",
          [
            "-u",
            "latex-renderer-update",
            "--",
            "/usr/bin/python3",
            "-I",
            "-B",
            "-S",
            "-c",
            preflight.toString() + "\nexec(STATE_PROGRAM)",
            action,
          ],
          { input, timeout: 5_000, env: { PATH: systemPath } },
        )
      );
    };
    transport.readPolicy = () => {
      const result = readState("read");
      if (result?.status !== 0)
        throw new Error("Could not verify the controller policy");
      return JSON.parse(result.stdout);
    };
    transport.checkFailure = (id, error) => {
      const result = readState("recover", JSON.stringify([id, error]));
      if (!result || result.error || ![0, 75].includes(result.status))
        throw new Error(
          "Could not verify the controller failure. Inspect the operation journal and restore the matching signed CLI if needed",
        );
      return result.status === 0;
    };
    transport.provision = (timeout) => {
      for (const args of [["host-boot", "provision"], ["mutation-permissions"]])
        execFileSync("/usr/bin/python3", ["-I", "-B", "-S", guard, ...args], {
          timeout,
          killSignal: "SIGKILL",
          env: { PATH: systemPath },
        });
    };
    transport.arm = (slots, hooks, unset) =>
      recoveryCommands(slots, hooks, unset, sources, execFileSync);
    globalThis[Symbol.for("latex-renderer.transport")] = transport;
  }
  const candidates = new Map();
  const identity = (fd) => {
    const { dev, ino } = fstatSync(fd, { bigint: true });
    return dev + ":" + ino;
  };
  // The isolated guard has already acquired these descriptions in order.
  // Match the freshly opened handle, including for older protocol 2 slots.
  const admission = new Map();
  for (const value of process.env.LATEX_RENDERER_ADMISSION_FDS?.split(",") ??
    []) {
    const fd = Number(value);
    if (!Number.isSafeInteger(fd) || fd < 3) deny();
    admission.set(identity(fd), fd);
  }
  delete process.env.LATEX_RENDERER_ADMISSION_FDS;
  if (admission.size)
    globalThis[Symbol.for("latex-renderer.admission")] = (fd) =>
      admission.get(identity(fd));
  if (slot || action === "bootstrap")
    globalThis[Symbol.for("latex-renderer.githubCli")] = (fd) => {
      if (
        !["/usr/local/bin/gh", "/usr/bin/gh"].includes(
          readlinkSync("/proc/self/fd/" + fd),
        )
      )
        deny();
      candidates.set(fd, identity(fd));
      return () => candidates.delete(fd);
    };
  function check(file, args, options) {
    if (
      options?.shell ||
      options?.argv0 ||
      !Array.isArray(args) ||
      args.some((arg) => typeof arg !== "string")
    )
      deny();
    const [first, second, third] = args;
    if (file === "/usr/bin/systemctl")
      return systemctl(action, operation, args);
    // v1.7.2 takes this compatibility lock during startup staging cleanup.
    if (
      action === "controller" &&
      file === "/usr/bin/flock" &&
      same(args, [
        "--exclusive",
        "--nonblock",
        "--no-fork",
        "--conflict-exit-code",
        "75",
        compatibility,
        "/bin/sh",
        "-c",
        "printf 'latex-renderer-mutation-lock-ready\n'; exec /usr/bin/cat >/dev/null",
      ])
    )
      return;
    if (
      file === "/usr/bin/flock" &&
      ((["--shared", "--exclusive"].includes(first) &&
        same(args.slice(1), [
          "--nonblock",
          "--conflict-exit-code",
          "75",
          "3",
        ])) ||
        (action === "backup" &&
          (same(args, ["3"]) ||
            (/^\d+$/.test(second) && same(args, ["--timeout", second, "3"])))))
    )
      return;
    if (
      file === "/usr/bin/getent" &&
      args.length === 2 &&
      ["passwd", "group"].includes(first) &&
      account.test(second)
    )
      return;
    if (
      file === "/usr/bin/id" &&
      args.length === 2 &&
      ["-u", "-g"].includes(first) &&
      account.test(second)
    )
      return;
    if (
      action === "helper" &&
      file === "/usr/bin/python3" &&
      same(args, backupReaderArgs)
    ) {
      const id = (flag) =>
        Number(
          execFileSync("/usr/bin/id", [flag, "latex-renderer"], {
            encoding: "utf8",
            timeout: 5000,
            env: { PATH: systemPath },
          }),
        );
      if (
        options.uid > 0 &&
        options.gid > 0 &&
        options.uid === id("-u") &&
        options.gid === id("-g")
      )
        return;
      deny();
    }
    if (
      file === "/usr/bin/python3" &&
      same(args.slice(0, 4), ["-I", "-B", "-S", guard])
    ) {
      if (
        action === "activation" &&
        args.length === 5 &&
        ["updater-activate", "updater-recover"].includes(args[4])
      )
        return;
      if (action === "helper" && same(args.slice(4), ["updater-check"])) return;
      if (
        ["install", "helper"].includes(action) &&
        same(args.slice(4), ["mutation-permissions"])
      )
        return;
      if (action === "helper" && args[4] === "isolated-build") {
        const [unit, input, version, digest, ...credentials] = args.slice(5);
        const staging = app + "/update-staging/";
        if (
          /^lr-build-[a-f0-9]{22}$/.test(unit) &&
          input?.startsWith(staging) &&
          /^(?:bootstrap|privileged)-[A-Za-z0-9]{6}\/build-input$/.test(
            input.slice(staging.length),
          ) &&
          /^[0-9]+\.[0-9]+\.[0-9]+(?:-rc\.[1-9][0-9]*)?$/.test(version) &&
          /^[a-f0-9]{64}$/.test(digest) &&
          credentials.length <= 2 &&
          new Set(credentials).size === credentials.length &&
          credentials.every((value) =>
            ["build-proxy.json", "build-extra-ca.pem"].some(
              (key) =>
                value ===
                "--property=LoadCredential=" + key + ":" + join(input, key),
            ),
          )
        )
          return;
      }
    }
    if (action === "install" || action === "helper") {
      if (
        file === "/usr/bin/setfacl" &&
        args.length === 3 &&
        first === "--set" &&
        /^u::r--,(?:u:\d+:r--,)?g::---,m::r--,o::---$/.test(second) &&
        third === "/proc/self/fd/3"
      )
        return;
      if (
        action === "install" &&
        file === "/usr/bin/python3" &&
        options.stdio?.[3] === 9 &&
        same(args, [
          "-I",
          "-B",
          "-S",
          "-c",
          "import fcntl; fcntl.fcntl(3, fcntl.F_SETLEASE, fcntl.F_WRLCK); fcntl.fcntl(3, fcntl.F_SETLEASE, fcntl.F_UNLCK)",
        ])
      )
        return;
      if (
        file === "/usr/bin/mount" &&
        first === "--bind" &&
        second === "--no-canonicalize" &&
        ((third === mutation && args[3] === compatibility) ||
          (third === compatibility && args[3] === mutation)) &&
        args.length === 4
      )
        return;
      if (
        file === "/usr/sbin/useradd" &&
        same(args, [
          "--system",
          "--gid",
          "latex-renderer",
          "--home-dir",
          "/var/lib/latex-renderer/update-manager",
          "--shell",
          "/usr/sbin/nologin",
          "latex-renderer-update",
        ])
      )
        return;
      if (
        file === "/usr/bin/python3" &&
        same(args, ["-I", "-B", "-S", join(libexec, "install-github-cli.py")])
      )
        return;
      if (
        file === "/proc/self/exe" &&
        first === "--check" &&
        args.length === 2 &&
        (sources.has(pathToFileURL(second).href) ||
          ["updater-entry.mjs", "updater-bootstrap.mjs"].some(
            (name) => second === join(app, "updater/bootstrap-v1", name),
          ))
      )
        return;
    }
    if (
      bootstrap &&
      file === "/usr/sbin/runuser" &&
      args.length === 7 &&
      first === "-u" &&
      second === "latex-renderer-update" &&
      third === "--" &&
      args[3] === "/usr/local/bin/node" &&
      args[4] === "-e" &&
      ["read", "write"].includes(args[6])
    ) {
      const source = sources.get(
        pathToFileURL(join(app, "updater/bootstrap-v1/updater-bootstrap.mjs"))
          .href,
      );
      if (
        !source?.toString().includes("const stateProgram = `" + args[5] + "`;")
      )
        deny();
      // Confirm an unchanged backup as the controller account. Keep the
      // frozen atomic replacement for a missing or different state.
      if (args[6] === "write")
        args[5] =
          args[5].replace(
            "else {const t=",
            "else if (!confirmed(data)) {const t=",
          ) +
          `
        function confirmed(data) {
          let fd;
          try {
            fd = fs.openSync(p, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
            const s = fs.fstatSync(fd);
            if (!s.isFile() || s.nlink !== 1 || s.uid !== process.getuid() || s.gid !== process.getgid() ||
                (s.mode & 0o7777) !== 0o640 || s.size !== data.length || !fs.readFileSync(fd).equals(data)) return false;
            fs.fsyncSync(fd);
            const current = fs.lstatSync(p);
            return current.dev === s.dev && current.ino === s.ino;
          } catch (error) {
            if (["ENOENT", "ELOOP", "EACCES"].includes(error.code)) return false;
            throw error;
          } finally {
            if (fd !== undefined) fs.closeSync(fd);
          }
        }
      `;
      args[3] = process.execPath;
      return;
    }
    if (action === "backup") {
      if (
        file === "/proc/self/exe" &&
        args.length === 2 &&
        first === join(process.cwd(), "deploy/scripts/restore-test.mjs") &&
        new RegExp("^/proc/" + process.pid + "/fd/[0-9]+$").test(second) &&
        sources.has(pathToFileURL(first).href)
      )
        return;
      if (
        file === "/usr/bin/age" &&
        absolute(third) &&
        absolute(args[4]) &&
        absolute(args[5]) &&
        same(args, ["-d", "-i", third, "-o", args[4], args[5]])
      )
        return;
      if (
        file === "/usr/bin/tar" &&
        absolute(second) &&
        (same(args, ["-xOf", second, "--occurrence=1", "manifest.json"]) ||
          same(args, [
            "-tvf",
            second,
            "--numeric-owner",
            "--full-time",
            "--quoting-style=escape",
          ]) ||
          (absolute(args[5]) &&
            same(args, [
              "-C",
              second,
              "--no-same-owner",
              "--no-same-permissions",
              "-xf",
              args[5],
            ])))
      )
        return;
    }
    if (action === "points") {
      if (
        operation === "create" &&
        ["/usr/sbin/runuser", "/usr/bin/tar", "/usr/bin/age"].includes(file)
      )
        return checkHelper(file, args, app);
      deny();
    }
    if (
      action === "bootstrap" &&
      file === "/usr/bin/tar" &&
      absolute(second) &&
      absolute(args[5]) &&
      same(args, [
        "-xzf",
        second,
        "--no-same-owner",
        "--no-same-permissions",
        "-C",
        args[5],
      ])
    )
      return;
    if (slot || action === "bootstrap") {
      if (
        file === "/usr/bin/sudo" &&
        action === "controller" &&
        same(args, ["-n", "--", join(libexec, "latex-renderer-update-helper")])
      )
        return;
      if (
        slot &&
        file === "/usr/bin/find" &&
        first.startsWith("/") &&
        (same(args.slice(1), ["-type", "l", "-print"]) ||
          same(args.slice(1), ["-xdev", "-type", "l", "-print", "-quit"]))
      )
        return;
      if (
        file === "/usr/bin/tar" &&
        absolute(second) &&
        (same(args, ["-tzf", second]) ||
          same(args, [
            "-tvzf",
            second,
            "--numeric-owner",
            "--full-time",
            "--quoting-style=c",
          ]))
      )
        return;
      if (
        slot &&
        file === "/usr/bin/bsdtar" &&
        first === "-xf" &&
        third === "--directory" &&
        absolute(second) &&
        absolute(args[3]) &&
        same(args.slice(4), [
          "--no-same-owner",
          "--no-same-permissions",
          "--no-acls",
          "--no-fflags",
          "--no-xattrs",
          "--safe-writes",
        ])
      )
        return;
      if (/^\/proc\/self\/fd\/[34]$/.test(file)) {
        const fd = options.stdio[Number(file.at(-1))];
        if (
          candidates.has(fd) &&
          candidates.get(fd) === identity(fd) &&
          githubArgs(args)
        )
          return;
      }
      if (action === "helper") return checkHelper(file, args, app);
    }
    deny();
  }
  const clean = (env) => {
    const result = { ...(env ?? process.env), PATH: systemPath };
    for (const key of Object.keys(result))
      if (
        /^(?:LATEX_RENDERER_GENERATION_FDS|LATEX_RENDERER_UPDATER_RELEASE|LISTEN_|LD_|PYTHON|NODE_OPTIONS|NODE_PATH|BASH_ENV|ENV$)/.test(
          key,
        )
      )
        delete result[key];
    return result;
  };
  ChildProcess.prototype.spawn = function (options) {
    const [argv0, ...args] = options.args;
    if (argv0 !== options.file) deny();
    // Archive listing is part of the fixed bootstrap-v1 interface.
    const file =
      options.file === "tar"
        ? "/usr/bin/tar"
        : action === "backup" && options.file === "age"
          ? "/usr/bin/age"
          : options.file;
    check(file, args, options);
    // Released slot modules use their own freshly opened descriptor both
    // for flock and for inheriting exclusion into the deployment driver.
    if (admission.size && Number.isInteger(options.stdio?.[3])) {
      const child = options.stdio[3];
      const inherited = admission.get(identity(child));
      if (inherited !== undefined) options.stdio[3] = inherited;
    }
    const env = clean(options.env);
    const envPairs = Object.entries(env)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => k + "=" + v);
    return original.call(this, {
      ...options,
      file,
      args: [file, ...args],
      env,
      envPairs,
    });
  };
  for (const [name, run] of Object.entries({ execFileSync, spawnSync })) {
    childProcess[name] = (file, args, options) => {
      if (
        action === "backup" &&
        file === "/usr/local/bin/node" &&
        args[0] === "deploy/scripts/restore-test.mjs"
      ) {
        file = "/proc/self/exe";
        args = [join(process.cwd(), args[0]), ...args.slice(1)];
      }
      check(file, args, options);
      if (
        transport &&
        file === "/usr/bin/systemctl" &&
        args[1] === manager &&
        ["start", "stop"].includes(args[0])
      ) {
        // Bootstrap-v1 restores the slot before its fallback start. The package
        // must first restore the paired policy, including the transport entry.
        if (
          transport.activating &&
          args[0] === "start" &&
          !JSON.parse(readFileSync(join(app, "updater/state.json"), "utf8"))
            .pending
        )
          return;
        return transport(args[0]);
      }
      const env = clean(options?.env);
      if (action === "backup" && file === "/proc/self/exe") {
        const compressed = deflateSync(manifest).toString("base64");
        for (let i = 0; i < compressed.length; i += 98304)
          env["LATEX_RENDERER_MANIFEST_" + i / 98304] = compressed.slice(
            i,
            i + 98304,
          );
        args = [...process.execArgv, ...args];
      }
      return run(file, args, { ...options, env });
    };
  }
  childProcess.execSync = deny;
  process.execve = deny;
  syncBuiltinESMExports();
  if (rollback || slot)
    await startSlot(rollback ? "rollback" : action, app, libexec, sources);
}
