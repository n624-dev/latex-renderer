#!/usr/bin/python3 -IBS
"""Resolve sealed host tools before starting the privileged runtime."""
import sys

if not (sys.flags.isolated and sys.flags.dont_write_bytecode and sys.flags.no_site):
    sys.exit("Start with /usr/bin/python3 -I -B -S")

from contextlib import contextmanager
import errno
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


def managed_runtime(*, confirmed=False, app=APP):
    root = app + "/host-runtime"
    selector = root + ("/confirmed" if confirmed else "/active")

    def resolve(target):
        if target == ".":
            return root
        if not GENERATION.fullmatch(target):
            raise ValueError("Expected a recognized host runtime generation")
        return root + "/" + target

    with open_sealed(selector, stat.S_ISDIR, links={selector: resolve}) as (path, _):
        version = None if path == root else GENERATION.fullmatch(os.path.basename(path))[1]
        return path + "/bin/node", path + "/corepack", version


def initial_corepack_version():
    with open_sealed(SERVER + "/node-runtime.json") as (_, fd):
        with os.fdopen(fd, encoding="utf-8", closefd=False) as source:
            metadata = json.load(source)
    package = metadata.get("corepack") if isinstance(metadata, dict) else None
    if not isinstance(package, dict):
        raise ValueError("Expected the installed host runtime metadata")
    return package.get("version")


def sha256(fd):
    with os.fdopen(fd, "rb", closefd=False) as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def sealed_tree(fd, path):
    """Yield sealed directories and files while their descriptors are open."""
    yield path, fd, os.fstat(fd)
    with os.scandir(fd) as entries:
        for entry in entries:
            info = os.stat(entry.name, dir_fd=fd, follow_symlinks=False)
            child_path = os.path.join(path, entry.name)
            kind = stat.S_ISDIR if stat.S_ISDIR(info.st_mode) else stat.S_ISREG
            child = checked_open(fd, entry.name, child_path, kind, info)
            try:
                if kind is stat.S_ISDIR:
                    yield from sealed_tree(child, child_path)
                else:
                    yield child_path, child, os.fstat(child)
            finally:
                os.close(child)


def file_version(info):
    return identity(info), info.st_size, info.st_ctime_ns


class CorepackPackage(NamedTuple):
    root: str
    entry: str
    versions: dict

    def revalidate(self):
        with open_sealed(self.root, stat.S_ISDIR) as (_, fd):
            current = {path: file_version(info) for path, _, info in sealed_tree(fd, self.root)}
            if current != self.versions:
                raise ValueError("Corepack package changed during validation")


def select_corepack(root, expected_version, *, compatibility=None, expected_files=None, active=None):
    """Bind the declared entry and registered hashes to the selected package."""
    if not isinstance(expected_version, str) or not re.fullmatch(VERSION, expected_version):
        raise ValueError("Expected a registered Corepack package version")
    files = None if expected_files is None else dict(expected_files)
    versions = {}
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
            elif files is not None:
                digest = sha256(child)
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
        return CorepackPackage(root, path, versions)


def clean_environment():
    return {"PATH": SYSTEM_PATH, "LANG": "C.UTF-8"}


def service_environment():
    return clean_environment() | {"NODE_USE_SYSTEM_CA": "1"}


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
              expected_sha256=None, corepack=None):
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
            environment = prepare_exec(service_environment(), preserve_fds)
            if corepack is not None:
                corepack.revalidate()
            with open_sealed(entry) as (_, checked):
                if corepack is not None and file_version(os.fstat(checked)) != corepack.versions[entry]:
                    raise ValueError("Corepack entry changed during validation")
                if identity(os.fstat(entry_fd)) != identity(os.fstat(checked)):
                    raise ValueError("Privileged script changed during validation")
            os.execve(node_fd, [executable, *flags, entry, *args], environment)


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
              expected_sha256=node["sha256"], corepack=selected)


def check_managed_corepack():
    node, root, version = managed_runtime(app=APP)
    if version is None:
        version = initial_corepack_version()
    active = APP + "/host-runtime/active"
    selected = select_corepack(root, version, compatibility=LOCAL_BIN + "/corepack", active=active)
    alias = LOCAL_BIN + "/node"
    links = {alias: exact_link(alias, node, via=active + "/bin/node")}
    _run_node(alias, selected.entry, ("--version",), links=links, corepack=selected)


def check_code_tree(directory, hashes=None):
    expected = dict(hashes or {})
    with open_sealed(directory, stat.S_ISDIR) as (_, fd):
        for path, child, info in sealed_tree(fd, directory):
            digest = expected.pop(path[len(directory) + 1:], None)
            if digest and (not stat.S_ISREG(info.st_mode) or sha256(child) != digest):
                raise ValueError("Expected the installed bootstrap-v1 modules")
    if expected:
        raise ValueError("Missing installed bootstrap-v1 modules")


def main(args):
    """Dispatch fixed host operations with their supported arguments."""
    match args:
        case ["corepack-check"]:
            check_managed_corepack()
        case ["runtime-refresh"] | ["runtime-refresh", "--recover"]:
            node, _, _ = managed_runtime(confirmed=len(args) == 2, app=APP)
            with open_sealed(APP + "/current", stat.S_ISDIR, links=release_links(APP)) as (release, _):
                check_code_tree(release + "/deploy/scripts")
                _run_node(node, "deploy/scripts/refresh-host-runtime.mjs", args[1:], cwd=release)
        case ["updater-status"] | ["updater-controller"]:
            node, _, _ = managed_runtime(app=APP)
            bootstrap = APP + "/updater/bootstrap-v1"
            check_code_tree(bootstrap, BOOTSTRAP_V1)
            # Both installed entries select the slot through UpdaterSlots.verify().
            if args[0] == "updater-status":
                _run_node(node, "updater-bootstrap.mjs", ("status",), cwd=bootstrap)
            else:
                with open_sealed(LIBEXEC + "/latex-renderer-updater-transport.mjs"):
                    _run_node(node, "latex-renderer-updater-controller.mjs", cwd=LIBEXEC)
        case ["host-boot", action] if action in ("provision", "auth", "finish"):
            node, _, _ = managed_runtime(confirmed=True, app=APP)
            policy = APP + "/updater/host-mutation-v1"
            check_code_tree(policy)
            _run_node(node, "host-mutation-boot.mjs", (action,), cwd=policy)
        case ["server-help"]:
            check_code_tree(SERVER)
            node = os.path.dirname(SERVER) + "/runtime/bin/node"
            _run_node(node, "deploy/scripts/n624-latex-server.mjs", ("setup", "--help"), cwd=SERVER)
        case _:
            raise ValueError("Expected a supported host runtime operation and arguments")


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except (OSError, ValueError) as error:
        sys.exit(f"{error}. {REPAIR}")
