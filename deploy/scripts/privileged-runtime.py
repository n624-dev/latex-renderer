#!/usr/bin/python3 -IBS
"""Resolve sealed host tools before starting the privileged runtime."""
import sys

if not (sys.flags.isolated and sys.flags.dont_write_bytecode and sys.flags.no_site):
    sys.exit("Start with /usr/bin/python3 -I -B -S")

from contextlib import contextmanager
import base64
import errno
import fcntl
import hashlib
import json
import os
import re
import stat
from typing import NamedTuple

APP = "/opt/latex-renderer"
SERVER = "/usr/lib/n624-latex/server"
LOCAL_BIN = "/usr/local/bin"
GH = LOCAL_BIN + "/gh"
LIBEXEC = "/usr/local/libexec"
BOOTSTRAP_V1 = {
    "updater-bootstrap.mjs": "ec59e9d2ead82c24b2ee1cbad27eb205c1824f87c5689764c19ae51f3d43b561",
    "updater-entry.mjs": "330b972ad055a815f0c7c2972f09aa853e604dafe176dbcdf35943eead841ac0",
    "updater-slots.mjs": "402ebdba9d848bf80ef461ef4c1a8fd8a055cb2248a54ac19c28ded4ca81fd8e",
    "published-release.mjs": "8c9d729f8ebc09cc520fa856a5185594bfbc717966cdc1fa7af39643dda771c8",
    "release-attestation.mjs": "b7acdd46acb37e89147776000801ea709410585e37d0e733b8c3c40f05a85131",
    "release-version.mjs": "d7a4ef1be08e3b6eadaabd007731b7d560f9bc6e110e82151542a6591f512eb6",
    "release-archive.mjs": "3a764abbbea928ed7a598154602d06dc2cc5797dacfc6d2c07bb3018d58bd298",
}
SYSTEM_PATH = "/usr/bin:/usr/sbin:/bin:/sbin"
REPAIR = (
    "Use root-owned, sealed host directories and verified Node.js, Corepack "
    "and GitHub CLI packages before retrying."
)
VERSION_PART = r"(?:0|[1-9][0-9]*)"
VERSION = rf"{VERSION_PART}\.{VERSION_PART}\.{VERSION_PART}"
NODE_VERSION = rf"(?:24|26)\.{VERSION_PART}\.{VERSION_PART}"
GENERATION = re.compile(rf"node-{NODE_VERSION}-corepack-({VERSION})")
DIRECTORY_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
FILE_FLAGS = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC


def components(path):
    if path == "/":
        return []
    if not path.startswith("/"):
        raise ValueError("Expected an absolute host path")
    parts = path[1:].split("/")
    if any(part in ("", ".", "..") for part in parts):
        raise ValueError("Expected a canonical host path")
    if parts[0] in ("proc", "sys", "dev"):
        raise ValueError("Expected a host filesystem path")
    return parts


def assert_sealed(info, path, kind):
    # The Linux access ACL mask is reflected in the group mode bits.
    if info.st_uid != 0 or info.st_mode & 0o022 or not kind(info.st_mode):
        raise ValueError(f"Expected a sealed root-owned host path: {path}")


def identity(info):
    return info.st_dev, info.st_ino


def checked_open(parent, name, path, kind, info):
    assert_sealed(info, path, kind)
    flags = DIRECTORY_FLAGS if kind is stat.S_ISDIR else FILE_FLAGS
    fd = os.open(name, flags, dir_fd=parent)
    try:
        opened = os.fstat(fd)
        assert_sealed(opened, path, kind)
        if identity(info) != identity(opened):
            raise ValueError(f"Host path changed during validation: {path}")
    except BaseException:
        os.close(fd)
        raise
    return fd


@contextmanager
def open_sealed(path, kind=stat.S_ISREG, *, links=None, executable=False, selections=None):
    """Yield a checked absolute path and its close-on-exec descriptor."""
    remaining = dict(links or {})
    parts = components(path)
    fd = os.open("/", DIRECTORY_FLAGS)
    try:
        assert_sealed(os.fstat(fd), "/", stat.S_ISDIR)
        path = "/"
        while parts:
            name, *parts = parts
            path = os.path.join(path, name)
            if path in remaining:
                resolve = remaining.pop(path)
                if selections is not None and path in selections:
                    target = selections[path]
                else:
                    info = os.stat(name, dir_fd=fd, follow_symlinks=False)
                    if not stat.S_ISLNK(info.st_mode) or info.st_uid != 0:
                        raise ValueError(f"Expected a root-owned host link: {path}")
                    target = resolve(os.readlink(name, dir_fd=fd))
                    if identity(info) != identity(os.stat(name, dir_fd=fd, follow_symlinks=False)):
                        raise ValueError(f"Host link changed during validation: {path}")
                    if selections is not None:
                        selections[path] = target
                parts = components(target) + parts
                root = os.open("/", DIRECTORY_FLAGS)
                os.close(fd)
                fd = root
                path = "/"
                assert_sealed(os.fstat(fd), path, stat.S_ISDIR)
                continue
            info = os.stat(name, dir_fd=fd, follow_symlinks=False)
            child = checked_open(fd, name, path, stat.S_ISDIR if parts else kind, info)
            os.close(fd)
            fd = child
        assert_sealed(os.fstat(fd), path, kind)
        if executable and not os.fstat(fd).st_mode & 0o111:
            raise ValueError(f"Host tool is not executable: {path}")
        yield path, fd
    finally:
        os.close(fd)


def exact_link(alias, path, *, via=None):
    targets = {path}
    if via is not None:
        targets.add(via)
    targets.update(os.path.relpath(target, os.path.dirname(alias)) for target in tuple(targets))

    def resolve(target):
        if target not in targets:
            raise ValueError(f"Unsupported host link: {alias}")
        return path

    return resolve


def release_links(app=APP):
    def resolve(target):
        relative = target.removeprefix(app + "/")
        if not re.fullmatch(r"releases/[A-Za-z0-9][A-Za-z0-9._-]*", relative):
            raise ValueError("Expected a direct release generation")
        return app + "/" + relative

    return {app + "/current": resolve}


def has_entry(fd, name):
    try:
        os.stat(name, dir_fd=fd, follow_symlinks=False)
    except FileNotFoundError:
        return False
    return True


def managed_runtime(*, confirmed=False, app=APP, selections=None):
    root = app + "/host-runtime"
    selector = root + ("/confirmed" if confirmed else "/active")

    def resolve(target):
        if target == ".":
            return root
        if not GENERATION.fullmatch(target):
            raise ValueError("Expected a recognized host runtime generation")
        return root + "/" + target

    # Only a genuinely absent pair denotes the original, direct-link layout.
    # In particular a dangling selector must never trigger this fallback.
    with open_sealed(root, stat.S_ISDIR) as (_, fd):
        if not has_entry(fd, os.path.basename(selector)):
            if has_entry(fd, "active" if confirmed else "confirmed"):
                raise ValueError("Missing managed runtime selector")
            node = root + "/bin/node"
            alias = LOCAL_BIN + "/node"
            with open_sealed(alias, links={alias: exact_link(alias, node)}, executable=True):
                return node, root + "/corepack", None

    with open_sealed(selector, stat.S_ISDIR, links={selector: resolve}, selections=selections) as (path, _):
        version = None if path == root else GENERATION.fullmatch(os.path.basename(path))[1]
        return path + "/bin/node", path + "/corepack", version


def initial_corepack_version(root):
    # Older installations retained only the sealed package itself. Never use
    # the currently installed APT client as the identity of a server copy.
    with open_sealed(root, stat.S_ISDIR) as (_, fd):
        name = "node-runtime.json" if has_entry(fd, "node-runtime.json") else "corepack/package.json"
    with open_sealed(root + "/" + name) as (_, fd):
        with os.fdopen(fd, encoding="utf-8", closefd=False) as source:
            metadata = json.load(source)
    if isinstance(metadata, dict) and name == "node-runtime.json":
        metadata = metadata.get("corepack")
    if not isinstance(metadata, dict):
        raise ValueError("Expected the installed host runtime metadata")
    return metadata.get("version")


def sha256(fd):
    with os.fdopen(fd, "rb", closefd=False) as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def sealed_tree(fd, path, *, links=None):
    """Yield sealed directories and files while their descriptors are open."""
    directory = os.fstat(fd)
    yield path, fd, directory
    with os.scandir(fd) as entries:
        for entry in entries:
            info = os.stat(entry.name, dir_fd=fd, follow_symlinks=False)
            child_path = os.path.join(path, entry.name)
            if links is not None and stat.S_ISLNK(info.st_mode):
                if info.st_uid:
                    raise ValueError("Expected a root-owned release dependency link")
                links[child_path] = os.readlink(entry.name, dir_fd=fd)
                yield child_path, None, info
                continue
            kind = stat.S_ISDIR if stat.S_ISDIR(info.st_mode) else stat.S_ISREG
            child = checked_open(fd, entry.name, child_path, kind, info)
            try:
                if kind is stat.S_ISDIR:
                    yield from sealed_tree(child, child_path, links=links)
                else:
                    yield child_path, child, os.fstat(child)
            finally:
                os.close(child)
    if file_version(os.fstat(fd)) != file_version(directory):
        raise ValueError(f"Directory changed during validation: {path}")


def walk_code(fd, root, release):
    if not release:
        yield from sealed_tree(fd, root)
        return

    # Release assembly allows pnpm dependency links. Never traverse a link
    # during the walk. Require its target to be an independently sealed entry.
    links, entries = {}, set()
    for path, child, info in sealed_tree(fd, root, links=links):
        if child is not None:
            entries.add(path)
        yield path, child, info
    for path, target in links.items():
        relative = path[len(root) + 1:]
        if (not re.match(r"(?:(?:apps|packages)/[^/]+/)?node_modules/", relative)
                or os.path.isabs(target)):
            raise ValueError("Invalid release dependency link")
        resolved = os.path.dirname(path)
        for part in target.split("/"):
            if part == "..":
                resolved = os.path.dirname(resolved)
            elif part not in ("", "."):
                resolved = os.path.join(resolved, part)
            if resolved not in entries:
                raise ValueError("Invalid release dependency link")


def file_version(info):
    return identity(info), info.st_size, info.st_ctime_ns


class CheckedTree(NamedTuple):
    root: str | None
    versions: dict
    digests: dict
    release: bool = False

    def revalidate(self):
        if self.root is not None:
            with open_sealed(self.root, stat.S_ISDIR) as (_, fd):
                entries = walk_code(fd, self.root, self.release)
                current = {path: file_version(info) for path, _, info in entries}
                if self.versions != current:
                    raise ValueError(f"Code tree changed during validation: {self.root}")

        # A previously visited subdirectory may have changed while the walk
        # was elsewhere. Compare against the identities captured at hashing.
        for path in self.digests:
            with open_sealed(path) as (_, fd):
                if file_version(os.fstat(fd)) != self.versions[path]:
                    raise ValueError(f"Verified module changed during validation: {path}")


class CorepackPackage(NamedTuple):
    entry: str
    tree: CheckedTree


def select_corepack(root, expected_version, *, compatibility=None, expected_files=None, active=None):
    """Bind the declared entry and registered hashes to the selected package."""
    if not isinstance(expected_version, str) or not re.fullmatch(VERSION, expected_version):
        raise ValueError("Expected a registered Corepack package version")
    files = None if expected_files is None else dict(expected_files)
    versions = {}
    digests = {}
    metadata = None
    with open_sealed(root, stat.S_ISDIR) as (_, fd):
        for path, child, info in sealed_tree(fd, root):
            versions[path] = file_version(info)
            if stat.S_ISDIR(info.st_mode):
                continue
            relative = path[len(root) + 1:]
            if relative == "package.json":
                with os.fdopen(child, "rb", closefd=False) as source:
                    raw = source.read()
                metadata = json.loads(raw.decode("utf-8"))
                digest = hashlib.sha256(raw).hexdigest()
            else:
                digest = sha256(child)
            digests[path] = digest
            if files is not None and files.pop(relative, None) != digest:
                raise ValueError("Corepack file does not match the registered package")
        if files:
            raise ValueError("Corepack package is missing registered files")
        if (
            not isinstance(metadata, dict)
            or metadata.get("name") != "corepack"
            or metadata.get("version") != expected_version
        ):
            raise ValueError("Corepack package identity does not match the host runtime")
        bins = metadata.get("bin")
        entry = bins.get("corepack") if isinstance(bins, dict) else None
        if not isinstance(entry, str):
            raise ValueError("Expected the Corepack package entry")
        entry = entry.removeprefix("./")
        path = root + "/" + entry
        components(path)
        links = {}
        if compatibility is not None and compatibility != path:
            via = active + "/corepack/" + entry if active else None
            links[compatibility] = exact_link(compatibility, path, via=via)
        with open_sealed(compatibility or path, links=links) as (_, entry_fd):
            if file_version(os.fstat(entry_fd)) != versions.get(path):
                raise ValueError("Corepack entry does not match the selected package")
        return CorepackPackage(path, CheckedTree(root, versions, digests))


def clean_environment():
    return {"PATH": SYSTEM_PATH, "LANG": "C.UTF-8"}


def service_environment():
    return clean_environment() | {"NODE_USE_SYSTEM_CA": "1"}


def controller_environment():
    credentials = "/run/credentials/latex-renderer-update-manager.service"
    token = credentials + "/update-manager-token"
    if (os.environ.get("CREDENTIALS_DIRECTORY", credentials) != credentials
            or os.environ.get("UPDATE_MANAGER_TOKEN_FILE") != token):
        raise ValueError("Expected the Update Manager service credential")
    user = os.environ.get("UPDATE_DEPLOY_USER", "")
    if not re.fullmatch(r"[a-z_][a-z0-9_-]{0,31}", user) or user in ("root", "latex-renderer-update"):
        raise ValueError("Expected a separate UPDATE_DEPLOY_USER")
    # update-manager.mjs also checks the account UID before pending activation.
    state = "/var/lib/latex-renderer/update-manager"
    environment = service_environment() | {
        "UPDATE_MANAGER_TOKEN_FILE": token, "UPDATE_DEPLOY_USER": user,
        "UPDATE_MANAGER_SOCKET": "/run/latex-renderer/update-manager.sock",
        "UPDATE_MANAGER_STATE_ROOT": state, "HOME": state + "/gh-home",
        "GH_CONFIG_DIR": state + "/gh-config", "GH_PROMPT_DISABLED": "1",
        "XDG_CACHE_HOME": state + "/gh-cache",
    }
    # The helper reloads the private settings. A partial configuration must
    # still require signing even if the settings disappear before apply.
    if "MCPB_SIGNING_CERT_FILE" in os.environ or "MCPB_SIGNING_KEY_FILE" in os.environ:
        environment["UPDATE_REQUIRE_MCPB_SIGNER"] = "1"
        # v1.7.4 only tests for presence. Never forward either private path.
        environment["MCPB_SIGNING_CERT_FILE"] = ""
    # Retain the controller's compact-mode and resource settings. Its normal
    # startup validators enforce the bounds and cross-field constraints.
    for key, pattern in {
        "RENDERER_RUNTIME_MODE": "classic|compact",
        "HTTP_IDLE_ENABLED": "true|false",
        "WORKER_IDLE_ENABLED": "true|false",
        "ALLOW_ROOTFUL_DOCKER": "true|false",
        **{name: r"[0-9]{1,10}" for name in (
            "MANAGER_IDLE_TIMEOUT_SECONDS", "UPDATE_MAX_BUNDLE_BYTES", "UPDATE_MAX_ARCHIVE_ENTRIES",
            "UPDATE_MAX_EXPANDED_BYTES", "UPDATE_MAX_EXPANDED_FILE_BYTES", "UPDATE_MAX_OPERATION_LOG_BYTES",
            "UPDATE_LOG_RETENTION_DAYS", "UPDATE_LOG_TOTAL_MAX_BYTES",
        )},
    }.items():
        if key in os.environ:
            if not re.fullmatch(pattern, os.environ[key]):
                raise ValueError(f"Invalid controller setting: {key}")
            environment[key] = os.environ[key]
    return environment


# A pathname check alone cannot cover Node's later imports. Before loading
# the main module, close the manifest descriptor and snapshot verified sources
# for both require() and import().
# Only the controller may proceed into a separately verified Updater slot.
SNAPSHOT_LOADER = """
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { buffer } from 'node:stream/consumers';
import { isBuiltin, registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
const sources = new Map();
async function readManifest() {
  if (recovery && import.meta.url.endsWith('#recovery')) return buffer(process.stdin);
  try {
    return readFileSync(manifestFd);
  } finally {
    closeSync(manifestFd);
  }
}
const manifest = await readManifest();
function verifiedSource([path, hash, device, inode]) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd, {bigint: true});
    if (!info.isFile() || info.dev !== BigInt(device) || info.ino !== BigInt(inode))
      throw new Error('Verified module identity changed before startup: ' + path);
    const source = readFileSync(fd);
    if (createHash('sha256').update(source).digest('hex') !== hash)
      throw new Error('Verified module changed before startup: ' + path);
    return source;
  } finally {
    closeSync(fd);
  }
}
const entries = new Map();
for (const record of JSON.parse(manifest)) {
  const path = record[0];
  const source = verifiedSource(record);
  if (recovery) entries.set(path, record);
  if (!path.endsWith('.sh')) sources.set(pathToFileURL(path).href, source);
}
if (recovery) {
  // systemd-run --pipe and the restore shell forward stdin to the Node
  // preload. Recheck the entry before dispatch and the entire set in Node.
  const preload = '--import=' + import.meta.url.split('#')[0] + '#recovery';
  function check(path) {
    if (!entries.has(path)) throw new Error('Unverified recovery entry: ' + path);
    return verifiedSource(entries.get(path));
  }
  globalThis[Symbol.for('latex-renderer.runRecovery')] = (args, options, command = '/proc/self/exe') => {
    const {stdio, ...rest} = options;
    const outputs = Array.isArray(stdio) ? stdio.slice(1) : [stdio, stdio];
    let argv;
    if (command === '/bin/sh') {
      const [script, ...flags] = args;
      // Execute the checked bytes, without reopening the shell script by name.
      const source = check(script).toString();
      if (!script.endsWith('/restore-managed-runtime.sh') || flags[0] === '--check-initial-image')
        return execFileSync(command, ['-c', source, script, ...flags], options);
      check(script.slice(0, script.lastIndexOf('/')) + '/image-manager.mjs');
      // sh -c supplies $0 separately from the public restore arguments.
      argv = ['-c', source, preload, ...flags];
    } else if (command === '/usr/bin/systemd-run') {
      const node = args.indexOf('/usr/local/bin/node');
      if (node < 0 || !args.includes('--pipe')) throw new Error('Invalid recovery service');
      check(args[node + 1]);
      argv = args.toSpliced(node + 1, 0, preload);
    } else {
      check(args[0]);
      argv = [preload, ...args];
    }
    return execFileSync(command, argv, {
      ...rest, input: manifest, stdio: ['pipe', ...outputs],
    });
  };
}
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('/') || specifier.startsWith('./') ||
        specifier.startsWith('../') || specifier.startsWith('file:')) {
      const url = new URL(specifier, context.parentURL ?? 'file:///').href;
      if (sources.has(url)) return {url, shortCircuit: true};
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (sources.has(url)) {
      let format = 'commonjs';
      if (url.endsWith('.mjs')) format = 'module';
      if (url.endsWith('.json')) format = 'json';
      if (url.endsWith('.js')) {
        let dir = new URL('.', url);
        while (dir.pathname !== '/') {
          const metadata = sources.get(new URL('package.json', dir).href);
          if (metadata) {
            if (JSON.parse(metadata).type === 'module') format = 'module';
            break;
          }
          dir = new URL('..', dir);
        }
      }
      return {source: sources.get(url), format, shortCircuit: true};
    }
    if (isBuiltin(url) || (slots && url.startsWith(slots)))
      return next(url, context);
    throw new Error('Module outside verified package: ' + url);
  }
});
"""


@contextmanager
def snapshot_option(trees, controller):
    manifest = []
    for tree in trees:
        for path, digest in tree.digests.items():
            # Release archives and build artifacts are checked by revalidate,
            # but must neither consume Node heap nor be importable as code.
            if tree.release and not path.endswith((
                ".mjs", ".cjs", ".js", ".json", "/deploy/scripts/wait-rootless-docker.sh",
                "/deploy/scripts/restore-managed-runtime.sh", "/deploy/scripts/configure-renderer-storage-acl.sh",
            )):
                continue
            device, inode = tree.versions[path][0]
            manifest.append([path, digest, str(device), str(inode)])
    if not manifest:
        yield []
        return
    slots = "file://" + APP + "/updater/slots/" if controller else None
    recovery = any(tree.release for tree in trees)
    # Keep argv independent of the number of dependencies. Pass only a sealed
    # anonymous file across exec, after checking systemd's descriptor range.
    fd = os.memfd_create("verified-modules", os.MFD_CLOEXEC | os.MFD_ALLOW_SEALING)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", closefd=False) as output:
            json.dump(manifest, output, separators=(",", ":"))
        os.lseek(fd, 0, os.SEEK_SET)
        fcntl.fcntl(fd, fcntl.F_ADD_SEALS,
                    fcntl.F_SEAL_WRITE | fcntl.F_SEAL_GROW | fcntl.F_SEAL_SHRINK | fcntl.F_SEAL_SEAL)
        source = (f"const manifestFd = {fd}, slots = {json.dumps(slots)}, "
                  f"recovery = {json.dumps(recovery)};\n" + SNAPSHOT_LOADER)
        os.set_inheritable(fd, True)
        yield ["--import=data:text/javascript;base64," + base64.b64encode(source.encode()).decode()]
    finally:
        os.close(fd)


def prepare_exec(environment, preserve_fds):
    environment = dict(environment)
    listen = {name: os.environ.get(name) for name in (
        "LISTEN_PID", "LISTEN_FDS", "LISTEN_FDNAMES", "LISTEN_PIDFDID",
    )}
    for name in listen:
        environment.pop(name, None)
    activation = ()
    if listen["LISTEN_PID"] == str(os.getpid()):
        count = listen["LISTEN_FDS"]
        if count is None or not re.fullmatch(r"[0-9]+", count):
            raise ValueError("Invalid systemd descriptor count")
        activation = range(3, 3 + int(count))
        environment.update((name, value) for name, value in listen.items() if value is not None)

    descriptors = {int(name) for name in os.listdir("/proc/self/fd")}
    keep = set(preserve_fds)
    if activation and activation.stop - 3 > len(descriptors):
        raise ValueError("Missing systemd activation descriptors")
    keep.update(activation)
    for fd in keep:
        if fd < 3 or not os.get_inheritable(fd):
            raise ValueError("Expected an inherited service descriptor")
    for fd in descriptors - keep - {0, 1, 2}:
        try:
            os.set_inheritable(fd, False)
        except OSError as error:
            if error.errno != errno.EBADF:
                raise
    return environment


def _run_node(node, script, args=(), *, cwd="/", flags=(), links=None, preserve_fds=(),
              expected_sha256=None, trees=(), controller=False):
    """Start Node with the checked script and working directory."""
    if any(not re.fullmatch(r"--max-old-space-size=[1-9][0-9]*", flag) for flag in flags):
        raise ValueError("Unsupported privileged Node option")
    policy = {"links": release_links() if links is None else links, "selections": {}}
    with open_sealed(cwd, stat.S_ISDIR, **policy) as (directory, directory_fd):
        script = os.path.join(directory, script)
        with (
            open_sealed(node, executable=True, **policy) as (executable, node_fd),
            open_sealed(script, **policy) as (entry, entry_fd),
        ):
            if expected_sha256 is not None and sha256(node_fd) != expected_sha256:
                raise ValueError("Node.js does not match the registered package")
            os.fchdir(directory_fd)
            environment = controller_environment() if controller else service_environment()
            environment = prepare_exec(environment, preserve_fds)
            with snapshot_option(trees, controller) as preload:
                for tree in trees:
                    tree.revalidate()
                with open_sealed(entry) as (_, checked):
                    version = file_version(os.fstat(checked))
                    if (file_version(os.fstat(entry_fd)) != version
                            or any(tree.versions[entry] != version for tree in trees if entry in tree.versions)):
                        raise ValueError("Privileged script changed during validation")
                os.execve(node_fd, [executable, *flags, *preload, entry, *args], environment)


def check_registered_corepack(record, *, local_bin=LOCAL_BIN):
    """Check Corepack using a sealed host registration."""
    with open_sealed(record) as (_, fd):
        with os.fdopen(fd, encoding="utf-8", closefd=False) as source:
            registration = json.load(source)
    if not isinstance(registration, dict):
        raise ValueError("Expected a host runtime registration")
    node, package = registration.get("node"), registration.get("corepack")
    for tool in (node, package):
        if not isinstance(tool, dict) or not all(
            isinstance(tool.get(key), str) and tool[key] for key in ("source", "path", "version")
        ):
            raise ValueError("Expected a registered package identity")
    if not re.fullmatch(NODE_VERSION, node["version"]) or not isinstance(node.get("sha256"), str):
        raise ValueError("Expected a registered Node.js 24 or 26 package")
    if not isinstance(package.get("files"), dict):
        raise ValueError("Expected the registered Corepack file hashes")
    selected = select_corepack(package["path"], package["version"],
                               compatibility=local_bin + "/corepack", expected_files=package["files"])
    alias = local_bin + "/node"
    links = {} if alias == node["path"] else {alias: exact_link(alias, node["path"])}
    _run_node(alias, selected.entry, ("--version",), links=links,
              expected_sha256=node["sha256"], trees=(selected.tree,))


def check_managed_corepack():
    selections = {}
    node, root, version = managed_runtime(app=APP, selections=selections)
    if version is None:
        version = initial_corepack_version(os.path.dirname(root))
    active = APP + "/host-runtime/active" if selections else None
    selected = select_corepack(root, version, compatibility=LOCAL_BIN + "/corepack", active=active)
    alias = LOCAL_BIN + "/node"
    links = {alias: exact_link(alias, node, via=active and active + "/bin/node")}
    _run_node(alias, selected.entry, ("--version",), links=links, trees=(selected.tree,))


def check_code_tree(directory, hashes=None, *, release=False):
    expected = dict(hashes or {})
    versions, digests = {}, {}
    with open_sealed(directory, stat.S_ISDIR) as (_, fd):
        for path, child, info in walk_code(fd, directory, release):
            versions[path] = file_version(info)
            name = path[len(directory) + 1:]
            if hashes is None:
                if stat.S_ISREG(info.st_mode):
                    digests[path] = sha256(child)
            elif name in expected or name == "mutation-lock.mjs":
                if not stat.S_ISREG(info.st_mode):
                    raise ValueError("Expected a regular bootstrap module")
                digests[path] = sha256(child)
                if name in expected and expected.pop(name) != digests[path]:
                    raise ValueError("Expected the installed bootstrap-v1 modules")
    if expected:
        raise ValueError("Missing installed bootstrap-v1 modules")
    return CheckedTree(directory, versions, digests, release)


def controller_modules():
    versions, digests = {}, {}
    for name in ("controller", "transport"):
        path = LIBEXEC + "/latex-renderer-updater-" + name + ".mjs"
        with open_sealed(path) as (_, fd):
            versions[path] = file_version(os.fstat(fd))
            digests[path] = sha256(fd)
    return CheckedTree(None, versions, digests)


def main(args):
    """Dispatch fixed host operations with their supported arguments."""
    match args:
        case ["corepack-check"]:
            check_managed_corepack()
        case ["runtime-refresh"] | ["runtime-refresh", "--recover"]:
            node, _, _ = managed_runtime(confirmed=True, app=APP)
            with open_sealed(APP + "/current", stat.S_ISDIR, links=release_links(APP)) as (release, _):
                scripts = check_code_tree(release + "/deploy/scripts")
                _run_node(node, "deploy/scripts/refresh-host-runtime.mjs", args[1:], cwd=release, trees=(scripts,))
        case ["updater-status"] | ["updater-controller"]:
            node, _, _ = managed_runtime(app=APP)
            bootstrap = APP + "/updater/bootstrap-v1"
            verified = check_code_tree(bootstrap, BOOTSTRAP_V1)
            # Both installed entries select the slot through UpdaterSlots.verify().
            if args[0] == "updater-status":
                _run_node(node, "updater-bootstrap.mjs", ("status",), cwd=bootstrap, trees=(verified,))
            else:
                _run_node(node, "latex-renderer-updater-controller.mjs", cwd=LIBEXEC,
                          trees=(verified, controller_modules()), controller=True)
        case ["host-boot", action] if action in ("provision", "auth", "finish"):
            node, _, _ = managed_runtime(confirmed=True, app=APP)
            policy = APP + "/updater/host-mutation-v1"
            boot = check_code_tree(policy)
            if action == "provision":
                _run_node(node, "host-mutation-boot.mjs", (action,), cwd=policy, trees=(boot,))
            else:
                selected = APP + "/current"
                if action == "finish":
                    selected = os.environ.get("LATEX_RENDERER_RECOVERY_RELEASE", "")
                    if not re.fullmatch(re.escape(APP) + r"/releases/[A-Za-z0-9][A-Za-z0-9._-]*", selected):
                        raise ValueError("Expected the queued release for boot recovery")
                with open_sealed(selected, stat.S_ISDIR, links=release_links(APP)) as (release, _):
                    recovery = check_code_tree(release, release=True)
                    trees = (boot, recovery)
                    # Compact activation's transport check imports the installed slots module.
                    if release + "/deploy/scripts/updater-socket-v1.mjs" in recovery.digests:
                        trees += (check_code_tree(APP + "/updater/bootstrap-v1", BOOTSTRAP_V1),)
                    _run_node(node, "host-mutation-boot.mjs", (action, release), cwd=policy, trees=trees)
        case ["server-help"]:
            server = check_code_tree(SERVER)
            node = os.path.dirname(SERVER) + "/runtime/bin/node"
            _run_node(node, "deploy/scripts/n624-latex-server.mjs", ("setup", "--help"),
                      cwd=SERVER, trees=(server,))
        case _:
            raise ValueError("Expected a supported host runtime operation and arguments")


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except (OSError, ValueError) as error:
        sys.exit(f"{error}. {REPAIR}")
