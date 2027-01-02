import "./host-readings.mjs";
import { Buffer } from "node:buffer";
import childProcess from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter, once } from "node:events";
import {
  appendFileSync,
  existsSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import filePromises from "node:fs/promises";
import { registerHooks, syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import process from "node:process";
import { PassThrough } from "node:stream";
import { URL } from "node:url";
import { runtimeIdentity } from "../../deploy/scripts/runtime-image-identity.mjs";

const root = process.env.IMAGE_MANAGER_TEST_HOST;
if (!root)
  throw new Error(
    "Image Manager host fixture requires a private fixture directory",
  );
const fixture = JSON.parse(readFileSync(join(root, "images.json"), "utf8"));
const workerUid = process.getuid() || 1;
const workerGid = process.getgid() || 1;
const clock = join(root, "epoch-ms");
const systemNow = Date.now;
Date.now = () =>
  existsSync(clock) ? Number(readFileSync(clock, "utf8")) : systemNow();
// The automatic cleanup probe runs every few minutes on a host.
if (process.env.IMAGE_MANAGER_TEST_FAST_PROBE) {
  const { setInterval } = globalThis;
  globalThis.setInterval = (callback) => setInterval(callback, 50);
}
process.geteuid = () => 0;
process.setgid = () => {};

registerHooks({
  load(url, context, next) {
    const loaded = next(url, context);
    if (
      url.endsWith("/deploy/scripts/runtime-builder.mjs") &&
      fixture.runtimeConfig
    ) {
      return {
        ...loaded,
        source: String(loaded.source).replace(
          "export async function preflightBuilder(",
          'export async function preflightBuilder(){return {DOCKER_HOST:"unix:///run/user/9901/docker.sock"}}; async function unusedPreflight(',
        ),
      };
    }
    if (!url.endsWith("/deploy/scripts/github-cli.mjs")) return loaded;
    const source = String(loaded.source).replace(
      "openCandidate = openGitHubCli",
      "openCandidate = async path => ({path, fd: 12345, close() {}})",
    );
    return { ...loaded, source };
  },
});

function inspect(args) {
  const ref = args[2];
  const format = args[4];
  const base = fixture.bases.find(
    (image) => image.Id === ref || image.RepoDigests.includes(ref),
  );
  const unavailableBase = join(root, "unavailable-base");
  if (
    base &&
    existsSync(unavailableBase) &&
    base.Id === readFileSync(unavailableBase, "utf8")
  )
    throw new Error(`Missing fixture Base ${ref}`);
  const runtime =
    builtImages.get(ref) ?? fixture.runtimes.find((image) => image.Id === ref);
  if (runtime && existsSync(join(root, "unavailable-runtime")))
    throw new Error(`Missing fixture Runtime ${ref}`);
  let image = base ?? runtime;
  if (!image && ref.endsWith(":latest")) image = fixture.bases[0];
  if (
    !image &&
    ref.startsWith("latex-renderer:") &&
    existsSync(join(root, "built-runtime"))
  )
    image = fixture.runtimes.find(
      (item) => item.Id === readFileSync(join(root, "built-runtime"), "utf8"),
    );
  if (!image) throw new Error(`Missing fixture image ${ref}`);
  if (args.includes("--platform"))
    throw new Error("Fixture Docker API 1.48 has no platform inspect");
  if (!format) return JSON.stringify([image]);
  if (format === "{{.Id}}") return image.Id;
  if (format === "{{json .}}") return JSON.stringify(image);
  const label = /"([^"]+)"/.exec(format)?.[1];
  return label ? (image.Config.Labels[label] ?? "") : "";
}

const realReadFile = filePromises.readFile;
const proxyDirectory = "/etc/latex-renderer";
const proxyFile = join(proxyDirectory, "docker-build-proxies.json");
const proxyStage = join(proxyDirectory, "docker-build-proxies-");
const mapProxyPath = (path) =>
  path === proxyDirectory ||
  path === proxyFile ||
  (typeof path === "string" && path.startsWith(proxyStage))
    ? join(root, path.slice(proxyDirectory.length))
    : path;
const realOpen = filePromises.open;
filePromises.open = async (path, ...args) => {
  const handle = await realOpen(mapProxyPath(path), ...args);
  if (path !== proxyFile) return handle;
  const realStat = handle.stat.bind(handle);
  handle.stat = async () => Object.assign(await realStat(), { uid: 0 });
  return handle;
};
const realLstat = filePromises.lstat;
const transaction = join(proxyDirectory, "installation-transaction");
const realRealpath = filePromises.realpath;
filePromises.realpath = (path, ...args) =>
  path === proxyDirectory || path === transaction
    ? Promise.resolve(path)
    : realRealpath(path, ...args);
filePromises.lstat = async (path, ...args) => {
  if (
    path === transaction ||
    (typeof path === "string" && path.startsWith(transaction + "/"))
  ) {
    try {
      const info = await realLstat(
        join(root, path.slice(proxyDirectory.length)),
        ...args,
      );
      return Object.assign(info, { uid: 0, gid: 0 });
    } catch (error) {
      throw Object.assign(error, { path });
    }
  }
  const info = await realLstat(mapProxyPath(path), ...args);
  return path === proxyDirectory ? Object.assign(info, { uid: 0 }) : info;
};
// The host mutation lock lives in a root-owned 0750 directory with a 0440
// lock file. Serve the runtime layout from the fixture and report the host
// ownership and modes, including the root-owned parent of the lock directory.
const runtimeParent = "/run";
const mutationDirectory = join(runtimeParent, "latex-renderer-mutation");
const mutationLock = join(mutationDirectory, "mutation.lock");
if (!existsSync(join(root, "mutation.lock")))
  writeFileSync(join(root, "mutation.lock"), "", { mode: 0o440 });
const mapMutationPath = (path) =>
  path === mutationDirectory || path === runtimeParent
    ? root
    : path === mutationLock
      ? join(root, "mutation.lock")
      : path;
const hostMutationStats = (path, info) => {
  if (
    path !== mutationDirectory &&
    path !== mutationLock &&
    path !== runtimeParent
  )
    return info;
  const big = typeof info.uid === "bigint";
  const value = (number) => (big ? BigInt(number) : number);
  const permissions =
    path === runtimeParent ? 0o755 : path === mutationDirectory ? 0o750 : 0o440;
  return Object.assign(info, {
    uid: value(0),
    mode: (info.mode & (big ? ~0o7777n : ~0o7777)) | value(permissions),
    ...(path === mutationLock ? { nlink: value(1) } : {}),
  });
};
const mappedLstat = filePromises.lstat;
filePromises.lstat = async (path, ...args) =>
  hostMutationStats(path, await mappedLstat(mapMutationPath(path), ...args));
const mappedOpen = filePromises.open;
filePromises.open = async (path, ...args) => {
  const handle = await mappedOpen(mapMutationPath(path), ...args);
  if (path !== mutationLock) return handle;
  const realStat = handle.stat.bind(handle);
  handle.stat = async (...statArgs) =>
    hostMutationStats(mutationLock, await realStat(...statArgs));
  return handle;
};
const realMkdtemp = filePromises.mkdtemp;
filePromises.mkdtemp = async (path, ...args) => {
  const stage = await realMkdtemp(mapProxyPath(path), ...args);
  return path === proxyStage
    ? join(proxyDirectory, stage.slice(root.length))
    : stage;
};
const realWriteFile = filePromises.writeFile;
filePromises.writeFile = (path, ...args) =>
  realWriteFile(mapProxyPath(path), ...args);
const realLink = filePromises.link;
filePromises.link = (source, target) =>
  realLink(mapProxyPath(source), mapProxyPath(target));
const realRm = filePromises.rm;
filePromises.rm = (path, ...args) => realRm(mapProxyPath(path), ...args);
const realChown = filePromises.chown;
filePromises.chown = (path, uid, gid) =>
  realChown(path, uid === 0 ? process.getuid() : uid, gid);
filePromises.readFile = (path, ...args) =>
  path === "/proc/4200/environ"
    ? Promise.resolve(readFileSync(join(root, "live-runtime"), "utf8"))
    : realReadFile(path, ...args);
const consumers = new Set(
  ["internal-api", "admin-api", "remote-mcp"].map(
    (name) => `latex-renderer-${name}.service`,
  ),
);
const started = new Set(
  existsSync(join(root, "running-consumers")) ? consumers : [],
);
const builtImages = new Map();

function recordPrivilegedDocker(command, env) {
  const config = env.DOCKER_CONFIG;
  const configPath = join(config, "config.json");
  const hasClientConfig = existsSync(configPath);
  const { uid, mode } = statSync(config);
  appendFileSync(
    join(root, "privileged-docker.log"),
    `${JSON.stringify({
      command,
      config,
      uid,
      mode: mode & 0o777,
      home: env.HOME,
      buildx: env.BUILDX_CONFIG,
      hasClientConfig,
      ...(hasClientConfig
        ? {
            clientConfig: JSON.parse(readFileSync(configPath, "utf8")),
            clientConfigMode: statSync(configPath).mode & 0o777,
          }
        : {}),
    })}\n`,
  );
}

function execute(command, args, options) {
  if (command === "/usr/bin/id")
    return String(args[0] === "-u" ? workerUid : workerGid);
  if (command === "/usr/bin/getent")
    return `fixture:x:${workerUid}:${workerGid}::${root}:/bin/sh`;
  if (command.endsWith("systemctl")) {
    const unit = args.at(-1);
    if (args[0] === "is-enabled") throw new Error("Disabled fixture unit");
    if (
      args[0] === "is-active" &&
      unit === "latex-renderer-image-refresh.timer"
    ) {
      if (!existsSync(join(root, "image-refresh-timer")))
        throw new Error("Inactive fixture timer");
      return "";
    }
    if (
      ["start", "restart", "stop"].includes(args[0]) ||
      (args[0] === "try-restart" && started.has(unit))
    ) {
      appendFileSync(join(root, "service.log"), `${args[0]} ${unit}\n`);
      if (args[0] === "stop") started.delete(unit);
      else {
        started.add(unit);
        const image = /^RENDERER_IMAGE=.*$/m.exec(
          readFileSync(process.env.RENDERER_ENV_FILE, "utf8"),
        )?.[0];
        // Restarted services can keep running with the image they had before.
        const ignored = join(root, "ignored-live-runtime");
        if (
          !existsSync(ignored) ||
          !image?.endsWith(readFileSync(ignored, "utf8"))
        )
          writeFileSync(join(root, "live-runtime"), `${image}\0`);
        const journal = join(
          process.env.IMAGE_MANAGER_STATE_ROOT,
          "activation-journal.json",
        );
        if (existsSync(journal))
          writeFileSync(join(root, "observed-journal"), readFileSync(journal));
      }
      return "";
    }
    if (existsSync(join(root, "managed-consumers")) && consumers.has(unit)) {
      if (args.includes("--property=MainPID")) return "4200";
      return `LoadState=loaded\nActiveState=${started.has(unit) ? "active" : "inactive"}\nResult=success\n`;
    }
    return "LoadState=not-found\nActiveState=inactive\n";
  }
  if (command === "/proc/self/fd/3" && options.stdio[3] === 12345) {
    if (args[0] === "--version") return "gh version 2.98.0";
    if (args.join(" ") === "attestation verify --help") return "";
    if (
      args[0] !== "attestation" ||
      args[1] !== "verify" ||
      !args.includes("--source-digest")
    )
      throw new Error("Expected signed checkpoint attestation verification");
    return "";
  }
  if (command === "/usr/bin/curl") {
    const ref = decodeURIComponent(
      /\/v1\.48\/images\/([^?]+)\/json\?manifests=true$/.exec(
        args.at(-1),
      )?.[1] ?? "",
    );
    if (!fixture.containerd || !existsSync(join(root, "native-image-inspect")))
      throw new Error("Native image metadata unavailable");
    const base = fixture.bases.find(({ Id }) => Id === ref);
    if (!base) throw new Error("Missing native image metadata");
    const { manifests } = JSON.parse(fixture.manifests[base.Id]);
    appendFileSync(join(root, "native-image-inspect.log"), `${ref}\n`);
    return JSON.stringify({
      ...base,
      Descriptor: { digest: base.Id },
      Manifests: manifests.map((descriptor) => ({
        ID: descriptor.digest,
        Descriptor: descriptor,
        Available: true,
        Kind: "image",
        ImageData: { Platform: descriptor.platform },
      })),
    });
  }
  if (command === "/bin/sh" && args[0].endsWith("build-language-runtime.sh")) {
    if (
      fixture.runtimeConfig &&
      options.env.DOCKER_HOST !== "unix:///run/user/9901/docker.sock"
    )
      throw new Error("Worker daemon used for manager build");
    recordPrivilegedDocker("build", options.env);
    const requiredProxy = join(root, "required-build-proxy");
    if (existsSync(requiredProxy)) {
      const client = JSON.parse(
        readFileSync(join(options.env.DOCKER_CONFIG, "config.json"), "utf8"),
      );
      const proxy =
        client.proxies?.[options.env.DOCKER_HOST] ?? client.proxies?.default;
      if (proxy?.httpsProxy !== readFileSync(requiredProxy, "utf8"))
        throw new Error(
          "TeX Live could not reach its mirror through the configured proxy",
        );
    }
    const deniedBase = join(root, "fail-build-base");
    if (
      existsSync(join(root, "fail-build")) ||
      (existsSync(deniedBase) && readFileSync(deniedBase, "utf8") === args[1])
    )
      throw new Error("Fixture Runtime build failed");
    const base = fixture.bases.find(
      (item) => item.Id === args[1] || item.RepoDigests.includes(args[1]),
    );
    const fingerprint =
      fixture.runtimes[0].Config.Labels[
        "jp.n624.latex-renderer.renderer-runtime-fingerprint"
      ];
    const runtime = fixture.runtimes.find(
      (item) =>
        item.Config.Labels["jp.n624.latex-renderer.base-image-id"] ===
          base?.Id &&
        item.Config.Labels[
          "jp.n624.latex-renderer.renderer-runtime-fingerprint"
        ] === fingerprint,
    );
    if (!base || !runtime) throw new Error("Missing Base and Runtime fixture");
    const expected = runtimeIdentity({
      baseImageId: base.Id,
      rendererFingerprint: fingerprint,
      languages: args.slice(4),
      snapshotDate: "2026-11-30",
    });
    if (args[3] !== `latex-renderer:${expected.tag}`)
      throw new Error("Unexpected Runtime build inputs");
    builtImages.set(runtime.Id, {
      ...runtime,
      ...(existsSync(join(root, "wrong-layers"))
        ? { RootFS: { Layers: [runtime.Id, runtime.Id] } }
        : {}),
      Config: {
        Labels: {
          ...runtime.Config.Labels,
          "jp.n624.latex-renderer.runtime-identity": expected.digest,
          "jp.n624.latex-renderer.languages": expected.languages.join(","),
        },
      },
    });
    appendFileSync(join(root, "builds"), `${runtime.Id}\n`);
    appendFileSync(
      join(root, "build-modes"),
      `${options.env.RUNTIME_NO_CACHE ?? "default"}\n`,
    );
    writeFileSync(join(root, "built-runtime"), runtime.Id);
    writeFileSync(join(root, "built-from"), args[1]);
    writeFileSync(
      options.env.RUNTIME_BUILD_METADATA_FILE,
      JSON.stringify({
        "containerimage.digest": fixture.containerd
          ? runtime.Id
          : "sha256:" + "f".repeat(64),
        "containerimage.config.digest":
          fixture.runtimeConfig ??
          (fixture.containerd ? "sha256:" + "f".repeat(64) : runtime.Id),
      }),
    );
    return "";
  }
  if (
    command === "/bin/sh" &&
    args[0].endsWith("smoke-test-renderer-basic.sh")
  ) {
    recordPrivilegedDocker("smoke", options.env);
    const deniedBase = join(root, "fail-validation-base");
    const builtFrom = join(root, "built-from");
    if (
      existsSync(deniedBase) &&
      existsSync(builtFrom) &&
      readFileSync(deniedBase, "utf8") === readFileSync(builtFrom, "utf8")
    )
      throw new Error("Fixture Runtime validation failed");
    return "";
  }
  if (command === "/usr/sbin/runuser" || command === "/usr/bin/docker") {
    const docker =
      command === "/usr/bin/docker"
        ? args
        : args.slice(args.indexOf("/usr/bin/docker") + 1);
    if (command === "/usr/bin/docker")
      recordPrivilegedDocker("inspect", options.env);
    appendFileSync(join(root, "docker.log"), `${JSON.stringify(docker)}\n`);
    if (docker[0] === "image" && docker[1] === "inspect")
      return inspect(docker);
    if (docker[0] === "pull") {
      if (command === "/usr/sbin/runuser")
        appendFileSync(
          join(root, "worker-pull-config"),
          `${args.find((arg) => arg.startsWith("DOCKER_CONFIG="))}\n`,
        );
      if (
        docker[1].endsWith(":latest") &&
        existsSync(join(root, "unavailable-latest"))
      )
        throw new Error("Fixture latest is unavailable");
      const interruptions = join(root, "interrupted-pulls");
      if (existsSync(interruptions)) {
        const left = Number(readFileSync(interruptions, "utf8"));
        writeFileSync(interruptions, String(left - 1));
        if (left > 0)
          throw new Error(
            "failed to copy: read tcp 192.0.2.1:49368->192.0.2.2:443: read: connection reset by peer",
          );
      }
      return "";
    }
    if (docker[0] === "run") {
      if (docker.includes("tlmgr")) return fixture.languages.join("\n");
      const script = docker.at(-1);
      if (script.includes("collection-lang"))
        return fixture.languages.join("\n");
      if (script.includes("tlmgr info")) return "amsmath\ntikz\nluatexja\n";
      if (script.includes("fc-list")) {
        if (process.env.FAIL_FONTS === "yes")
          throw new Error("Fixture font inventory failed");
        return "Noto Serif\n";
      }
      return "";
    }
  }
  throw new Error(`Unexpected host command: ${command} ${args.join(" ")}`);
}

childProcess.execFileSync = execute;
const realSpawn = childProcess.spawn;
childProcess.spawn = (command, args, options) => {
  if (
    process.env.TEST_STALL_INVENTORY &&
    command === "/usr/sbin/runuser" &&
    args.includes("run")
  ) {
    // Expire the capture deadline as soon as the inventory command has started.
    const schedule = globalThis.setTimeout;
    globalThis.setTimeout = (callback, ms) => {
      globalThis.setTimeout = schedule;
      return schedule(callback, ms > 0 && ms < 300_000 ? 0 : ms);
    };
    return realSpawn("/bin/sleep", ["2"], options);
  }
  if (command === "/usr/bin/head") {
    const { uid, gid, ...readOptions } = options;
    if (uid !== workerUid || gid !== workerGid)
      throw new Error("Expected worker identity for proxy migration");
    return realSpawn(command, args, readOptions);
  }
  if (
    command === "/usr/bin/flock" &&
    process.argv[2] === "--restore-runtime" &&
    args.includes("--timeout")
  ) {
    const seconds = Number(args[args.indexOf("--timeout") + 1]);
    if (!(seconds > 0 && seconds <= 30))
      throw new Error("Expected a bounded lock wait");
    if (process.env.TEST_WAIT_FOR_RELEASE)
      return realSpawn(
        "/bin/sh",
        [
          "-c",
          `
        /usr/bin/flock --nonblock --conflict-exit-code 75 3 && exit 1
        [ "$?" = 75 ] || exit 1
        touch "$IMAGE_MANAGER_TEST_HOST/contended"
        exec /usr/bin/flock "$@"
      `,
          "fixture",
          ...args,
        ],
        options,
      );
    // Expire a contended wait immediately in synchronous restore tests.
    writeFileSync(join(root, "wait-seconds"), String(seconds));
    args[args.indexOf("--timeout") + 1] = "0.01";
  }
  if (command === "/usr/bin/flock")
    return realSpawn(
      command,
      args.map((arg) =>
        arg === "/run/latex-renderer/mutation.lock"
          ? join(root, "mutation.lock")
          : arg,
      ),
      options,
    );
  if (
    fixture.runtimeConfig &&
    command === "/usr/sbin/runuser" &&
    args.at(-1) === "load"
  ) {
    return realSpawn(
      "/bin/sh",
      [
        "-c",
        'cat > "$1" && test ! -f "$2"',
        "fixture",
        join(root, "received.tar"),
        join(root, "fail-load"),
      ],
      options,
    );
  }
  if (
    fixture.runtimeConfig &&
    command === "/usr/bin/docker" &&
    args[1] === "save" &&
    args[3] === fixture.runtimes[0].Id
  ) {
    const builder =
      options.env.DOCKER_HOST === "unix:///run/user/9901/docker.sock";
    const archive = builder
      ? "runtime.tar"
      : existsSync(join(root, "false-inspect"))
        ? "base.tar"
        : "received.tar";
    return realSpawn("/usr/bin/cat", ["--", join(root, archive)], options);
  }
  if (
    command === "/usr/bin/docker" &&
    args[0] === "image" &&
    args[1] === "save"
  ) {
    if (
      options.shell !== false ||
      args[2] !== "--" ||
      !fixture.containerd ||
      !fixture.bases.some(({ Id }) => Id === args[3])
    )
      throw new Error("Unexpected local Base export");
    recordPrivilegedDocker("save", options.env);
    const archive = join(root, "base.tar");
    if (existsSync(join(root, "stall-base-export"))) {
      const child = realSpawn("/bin/sleep", ["60"], options);
      writeFileSync(join(root, "stalled-save-pid"), `${child.pid}\n`);
      return child;
    }
    return realSpawn("/usr/bin/cat", ["--", archive], options);
  }
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.exitCode = null;
  child.signalCode = null;
  child.kill = (signal) => {
    child.signalCode = signal;
    child.emit("close", null);
    return true;
  };
  globalThis.queueMicrotask(() => {
    let code = 0;
    try {
      child.stdout.end(execute(command, args, options));
      child.stderr.end();
    } catch (error) {
      child.stdout.end();
      child.stderr.end(error.message);
      code = 1;
    }
    child.exitCode = code;
    child.emit("close", code);
  });
  return child;
};
syncBuiltinESMExports();

const gitHash = (type, bytes) =>
  createHash("sha1").update(`${type} ${bytes.length}\0`).update(bytes).digest();
const realFetch = globalThis.fetch;
let checkpointResumed = false;
globalThis.fetch = async (url, options) => {
  const { hostname, pathname } = new URL(url);
  if (hostname === "127.0.0.1") return realFetch(url, options);
  if (
    hostname === "api.github.com" ||
    hostname === "raw.githubusercontent.com"
  ) {
    const { commit, catalog, unavailable, pause, unpublished } = JSON.parse(
      readFileSync(join(root, "publication.json"), "utf8"),
    );
    // GitHub answers 404 for the publication branch before its first catalog.
    if (unpublished)
      return globalThis.Response.json(
        {
          message:
            unpublished === "repository" ? "Not Found" : "Branch not found",
        },
        { status: 404 },
      );
    const bytes = Buffer.from(
      JSON.stringify({
        payload: JSON.stringify(catalog),
        bundle: { mock: true },
      }),
    );
    const tree = gitHash(
      "tree",
      Buffer.concat([
        Buffer.from("100644 advisories.json\0"),
        gitHash("blob", bytes),
      ]),
    ).toString("hex");
    if (hostname === "api.github.com")
      return globalThis.Response.json({
        name: "renderer-security-advisories",
        commit: { sha: commit, commit: { tree: { sha: tree } } },
      });
    if (pause && !checkpointResumed) {
      const resumed = once(process, "message");
      process.send("checkpoint-requested");
      const [message] = await resumed;
      if (message !== "resume-checkpoint")
        throw new Error("Unexpected fixture command");
      checkpointResumed = true;
    }
    return unavailable
      ? new globalThis.Response(null, { status: 503 })
      : new globalThis.Response(bytes);
  }
  if (hostname === "ghcr.io") {
    if (pathname === "/token")
      return globalThis.Response.json({ token: "fixture" });
    appendFileSync(join(root, "registry.log"), `${pathname}\n`);
    if (existsSync(join(root, "registry-metadata-removed")))
      return new globalThis.Response(null, { status: 404 });
    const ref = pathname.split("/").at(-1);
    const bytes = fixture.manifests?.[ref];
    if (bytes)
      return new globalThis.Response(bytes, {
        headers: {
          "docker-content-digest": `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
        },
      });
    return new globalThis.Response(null, { status: 404 });
  }
  throw new Error(`Unexpected network request: ${url}`);
};
