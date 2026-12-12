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

APP = "/opt/latex-renderer"
GH = "/usr/local/bin/gh"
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


def exact_link(alias, path):
    relative = os.path.relpath(path, os.path.dirname(alias))

    def resolve(target):
        if target not in (path, relative):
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


def managed_runtime(*, confirmed=False, app=APP, initial_version=None):
    root = app + "/host-runtime"
    selector = root + ("/confirmed" if confirmed else "/active")

    def resolve(target):
        if target == ".":
            return root
        if not GENERATION.fullmatch(target):
            raise ValueError("Expected a recognized host runtime generation")
        return root + "/" + target

    with open_sealed(selector, stat.S_ISDIR, links={selector: resolve}) as (path, _):
        version = initial_version if path == root else GENERATION.fullmatch(os.path.basename(path))[1]
        return path + "/bin/node", path + "/corepack", version


def read_package(root_fd, root):
    info = os.stat("package.json", dir_fd=root_fd, follow_symlinks=False)
    fd = checked_open(root_fd, "package.json", root + "/package.json", stat.S_ISREG, info)
    with os.fdopen(fd, encoding="utf-8") as file:
        return json.load(file)


def sha256(fd):
    with os.fdopen(fd, "rb", closefd=False) as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def check_tree(fd, path, files=None, prefix=""):
    with os.scandir(fd) as entries:
        for entry in entries:
            info = os.stat(entry.name, dir_fd=fd, follow_symlinks=False)
            child_path = os.path.join(path, entry.name)
            kind = stat.S_ISDIR if stat.S_ISDIR(info.st_mode) else stat.S_ISREG
            child = checked_open(fd, entry.name, child_path, kind, info)
            try:
                if kind is stat.S_ISDIR:
                    check_tree(child, child_path, files, prefix + entry.name + "/")
                elif files is not None and files.pop(prefix + entry.name, None) != sha256(child):
                    raise ValueError("Corepack file does not match the registered package")
            finally:
                os.close(child)


def corepack_path(root, expected_version, *, compatibility=None, expected_files=None):
    """Check the Corepack package selected by the managed or registered layout."""
    if not isinstance(expected_version, str) or not re.fullmatch(VERSION, expected_version):
        raise ValueError("Expected a registered Corepack package version")
    with open_sealed(root, stat.S_ISDIR) as (_, fd):
        metadata = read_package(fd, root)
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
        files = None if expected_files is None else dict(expected_files)
        check_tree(fd, root, files)
        if files:
            raise ValueError("Corepack package is missing registered files")
        with open_sealed(path) as (_, entry_fd):
            if compatibility is not None and compatibility != path:
                links = {compatibility: exact_link(compatibility, path)}
                with open_sealed(compatibility, links=links) as (_, alias_fd):
                    if identity(os.fstat(alias_fd)) != identity(os.fstat(entry_fd)):
                        raise ValueError("Corepack compatibility entry does not match the package")
        return path


def clean_environment():
    return {"PATH": SYSTEM_PATH, "LANG": "C.UTF-8"}


def service_environment():
    return clean_environment() | {"NODE_USE_SYSTEM_CA": "1"}


def prepare_exec(environment, preserve_fds):
    environment = dict(environment)
    listen = {name: os.environ.get(name) for name in ("LISTEN_PID", "LISTEN_FDS", "LISTEN_FDNAMES")}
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


def run_node(node, script, args=(), *, cwd="/", flags=(), links=None, preserve_fds=(),
             expected_sha256=None):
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
            with open_sealed(entry) as (_, checked):
                if identity(os.fstat(entry_fd)) != identity(os.fstat(checked)):
                    raise ValueError("Privileged script changed during validation")
            os.execve(node_fd, [executable, *flags, entry, *args], environment)


def run_registered_node(record, script=None, args=(), *, cwd="/", local_bin="/usr/local/bin"):
    """Use a sealed host registration, or check its Corepack version when no script is given."""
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
    entry = corepack_path(package["path"], package["version"],
                          compatibility=local_bin + "/corepack", expected_files=package["files"])
    alias = local_bin + "/node"
    links = release_links()
    if alias != node["path"]:
        links[alias] = exact_link(alias, node["path"])
    if script is None:
        script, args = entry, ("--version",)
    run_node(alias, script, args, cwd=cwd, links=links, expected_sha256=node["sha256"])


def main(args):
    if len(args) == 2 and args[0] in ("file", "directory"):
        kind = stat.S_ISREG if args[0] == "file" else stat.S_ISDIR
        with open_sealed(args[1], kind, links=release_links()):
            return
    if len(args) >= 2 and args[0] in ("node", "confirmed-node"):
        node, _, _ = managed_runtime(confirmed=args[0] == "confirmed-node")
        run_node(node, args[1], args[2:])
        return
    if args == ["corepack-check"]:
        node, root, expected_version = managed_runtime()
        entry = corepack_path(root, expected_version)
        run_node(node, entry, ("--version",))
        return
    raise ValueError("Expected file PATH, directory PATH, node SCRIPT, confirmed-node SCRIPT, or corepack-check")


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except (OSError, ValueError) as error:
        sys.exit(f"{error}. {REPAIR}")
