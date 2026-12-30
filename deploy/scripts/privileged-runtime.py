#!/usr/bin/python3 -IBS
"""Resolve sealed host tools before starting the privileged runtime."""
import sys

if not (sys.flags.isolated and sys.flags.dont_write_bytecode and sys.flags.no_site):
    sys.exit("Start with /usr/bin/python3 -I -B -S")

from contextlib import contextmanager, ExitStack
from enum import Enum
import base64
import errno
import fcntl
import grp
import hashlib
import json
import os
import pwd
import re
import select
import shutil
import signal
import socket
import stat
import subprocess
import tarfile
import time
import zlib
from tempfile import TemporaryDirectory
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
# sha256sum lists (sorted by release-relative path) from the tagged archives.
# Refresh needs deploy/scripts only. Boot also imports setup and LAN modules.
PREDECESSORS = {
    "1.7.2": ("fb1bd687ca042b37ea69972ddef239bee46afa29fc156b97b2ef539f82f16e1d",
              "838db6f5bf4bfae73e453a2f8d6304c6fef339909d2bdc2cb2c5e4f5347d382f"),
    "1.7.4": ("9d81e5f0114ecb146b386686e7e0d249ead1e19d1d8e07fbd86cf30e79dd76f7",
              "b3da1c56a75893a92ee34e653f016a22b0fd5f33bb1107f7365f009436458fb1"),
}
# RuntimeDirectory= of the periodic units. Other units can only read it.
CHECKED_FILES = "/run/latex-renderer-checked"
SYSTEM_PATH = "/usr/bin:/usr/sbin:/bin:/sbin"
REPAIR = (
    "Use root-owned, sealed host directories and verified Node.js, Corepack "
    "and GitHub CLI packages before retrying."
)
STORE_REPAIR = "Re-run prepare-host.sh or the sudo deployment to install matching host units and guard"
PREFLIGHT_VERSIONS = ("1.7.4", "1.7.5", "1.7.6", "1.7.7", "1.7.8")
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


def boot_node(pins, *, refresh=False):
    """Resolve the confirmed generation or setup's independent Node launcher."""
    root = APP + "/host-runtime"
    tools = os.environ.get("LATEX_RENDERER_TOOL_GENERATION")
    if tools and not refresh and tools in pins.locks and not os.path.lexists(root + "/confirmed"):
        return tools + "/node", None
    with open_sealed(APP, stat.S_ISDIR) as (_, fd):
        installed = has_entry(fd, "host-runtime")
    if installed:
        with open_sealed(root, stat.S_ISDIR) as (_, fd):
            if has_entry(fd, "active") or has_entry(fd, "confirmed"):
                # Verify active when it exists, then refresh from the confirmed runtime.
                if has_entry(fd, "active"):
                    managed_runtime(app=APP)
                node = managed_runtime(confirmed=True, app=APP)[0]
                pins.pin(node)
                return node, None
    if refresh and (not installed or os.path.realpath(LOCAL_BIN + "/node") != root + "/bin/node"):
        return None
    return active_node(pins, confirmed=True)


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
    # A caller can check the same descriptor more than once.
    os.lseek(fd, 0, os.SEEK_SET)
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


# Consume the manifest before loading the main module and snapshot verified
# sources for both require() and import().
SNAPSHOT_LOADER = """
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Socket } from 'node:net';
import { once } from 'node:events';
import { buffer } from 'node:stream/consumers';
import { isBuiltin, registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
const sources = new Map();
async function readManifest() {
  if (recovery && import.meta.url.endsWith('#runuser')) {
    closeSync(4);
    const socket = new Socket({fd: 3, readable: true, writable: false});
    const closed = once(socket, 'close');
    try { return await buffer(socket); }
    finally {
      socket.destroy();
      await closed;
    }
  }
  if (recovery && ['#recovery', '#probe'].includes(new URL(import.meta.url).hash)) {
    if (process.argv0 === '/proc/self/fd/3') closeSync(3);
    return buffer(process.stdin);
  }
  const parts = [];
  for (let i = 0; i < manifestParts; i++) {
    const key = 'LATEX_RENDERER_MANIFEST_' + i;
    parts.push(process.env[key]);
    delete process.env[key];
  }
  const {inflateSync} = await import('node:zlib');
  return inflateSync(Buffer.from(parts.join(''), 'base64'));
}
const manifest = await readManifest();
function verifiedSource([path, hash, device, inode], opened) {
  const fd = opened ?? openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd, {bigint: true});
    if (!info.isFile() || info.dev !== BigInt(device) || info.ino !== BigInt(inode))
      throw new Error('Verified module identity changed before startup: ' + path);
    const source = readFileSync(fd);
    if (createHash('sha256').update(source).digest('hex') !== hash)
      throw new Error('Verified module changed before startup: ' + path);
    return source;
  } finally {
    if (opened === undefined) closeSync(fd);
  }
}
const entries = new Map();
for (const record of JSON.parse(manifest)) {
  const path = record[0];
  const source = verifiedSource(record);
  if (recovery) entries.set(path, record);
  if (recovery ? /[.](?:mjs|cjs|js|json)$/.test(path) : !path.endsWith('.sh'))
    sources.set(pathToFileURL(path).href, source);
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
      if (url.endsWith('.ts')) format = 'module-typescript';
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
    if (isBuiltin(url))
      return next(url, context);
    throw new Error('Module outside verified package: ' + url);
  }
});
"""


# Keep the Corepack and controller preloads independent of the recovery protocol.
RECOVERY_DISPATCH = r"""
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { readdirSync, realpathSync, statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
if (recovery) {
  const { ChildProcess, execFileSync, spawn, spawnSync } = childProcess;
  const originalSpawn = ChildProcess.prototype.spawn;
  const execve = process.execve;
  const preload = '--import=' + import.meta.url.split('#')[0];
  const workerEnv = ['/usr/bin/env', '-i', 'PATH=' + systemPath];
  const clean = [...workerEnv, 'LANG=C.UTF-8'];
  const localNode = '/usr/local/bin/node';
  const keylessConfig = /^\/run\/latex-renderer-keyless-check-[A-Za-z0-9]{6}\/client\.json$/;
  // Match complete argument lists. Variable operands must never be options,
  // even when a tool accepts flags after its command or positional arguments.
  const number = /^\d+$/, absolute = /^\/.+$/, account = /^[^-\s/][^\s/]*$/;
  const output = /^(?:\.|\/.+)$/, loop = /^\/dev\/loop\d+$/;
  const quotaMount = /^\/.*$/;
  const quota = ['-P', number, '0', number, '0', number, quotaMount];
  const acl = ['--set', /^u::rwx,u:\d+:rwx,u:\d+:rwx,g::---,m::rwx,o::---$/, output];
  const systems = {
    '/usr/bin/mount': [
      ['--bind', '--no-canonicalize', absolute, absolute],
      ['-t', 'ext4', '-o', 'loop,prjquota,nodev,nosuid,noexec', absolute, absolute],
    ],
    '/usr/bin/id': [['-u'], ['-u', account], ['-g', account], ['-G', 'latex-render-worker'],
                    ['-u', '--', account], ['-g', '--', account]],
    '/usr/bin/getent': [['group', 'latex-renderer'], ['--', 'passwd', account]],
    '/usr/bin/ss': [['-H', '-ltne'], ['-H', '-ltn']],
    '/usr/bin/age-keygen': [[], ['-y']],
    '/usr/bin/curl': [
      ['--disable', '--silent', '--show-error', '--fail', '--noproxy', '*',
       '--unix-socket', /^\/run\/user\/\d+\/docker\.sock$/,
       /^http:\/\/localhost\/v1\.48\/images\/sha256%3A[a-f0-9]{64}\/json\?manifests=true$/],
      ['--disable', '--proto', '=http,https', '--proto-redir', '=http,https', '--globoff',
       '--fail', '--location', '--retry', '3', '--retry-delay', '1', '--connect-timeout', '10',
       '--max-time', number, '--silent', '--show-error', '--output', absolute, '--',
       /^https?:\/\/.+\/tlpkg\/texlive\.tlpdb\.xz$/],
    ],
    '/usr/bin/xz': [['-dc', '--', absolute]],
    '/usr/bin/head': [['-c', number, '--', absolute]],
    '/usr/bin/chmod': [['-R', 'a+rX', absolute]],
    '/usr/bin/apt-get': [['update'], ['install', '-y', '--no-install-recommends', 'e2fsprogs', 'quota']],
    '/usr/bin/dpkg-query': [['-W', '-f=${db:Status-Status}', 'n624-latex']],
    '/usr/bin/fallocate': [['-l', number, absolute]],
    '/usr/sbin/losetup': [['--find'], ['--set-capacity', loop], ['--list', '--noheadings', '--output', 'BACK-FILE', loop]],
    '/usr/sbin/mkfs.ext4': [['-q', '-F', '-b', number, '-m', '0', '-N', number, '-O', 'project,quota',
                            '-E', 'quotatype=prjquota,nodiscard', absolute]],
    '/usr/sbin/resize2fs': [[loop]],
    '/usr/sbin/setquota': [quota, ['-F', 'xfs', ...quota]],
    '/usr/sbin/quotaon': [['-p', '-P', quotaMount]],
    '/usr/sbin/repquota': [['-P', '-n', '-v', '-O', 'csv', quotaMount]],
    '/usr/bin/chattr': [['-p', number, '+P', output]],
    '/usr/bin/lsattr': [['-p', '-d', '.'], ['-pd', '--', absolute]],
    '/usr/sbin/zfs': [['get', '-Hp', '-o', 'value', /^(?:quota|refquota|project(?:obj)?quota@\d+)$/,
                       /^[A-Za-z0-9][A-Za-z0-9_.:/%-]*$/]],
    '/usr/bin/findmnt': [
      ['--mountpoint', absolute, '--noheadings', '--output', 'SOURCE'],
      ['--json', '--target', absolute, '--output', 'TARGET,FSTYPE,OPTIONS'],
      ['-n', '-o', 'UUID', '--target', absolute],
    ],
    '/usr/bin/btrfs': [['inspect-internal', 'rootid', absolute]],
    '/usr/bin/setfacl': [acl, ['-d', ...acl]],
  };
  function checkForms(args, forms) {
    if (!forms.some(form => form.length === args.length && form.every((expected, i) =>
        typeof expected === 'string' ? args[i] === expected : expected.test(args[i])))) deny();
  }
  const descriptors = new Map();
  const shells = new Map();
  function identity(info) { return String(info.dev) + ':' + info.ino; }
  function selectedNode() {
    const fd = openSync('/proc/self/exe', constants.O_RDONLY);
    try {
      if (identity(statSync(nodePath, {bigint: true})) !== nodeIdentity ||
          identity(fstatSync(fd, {bigint: true})) !== nodeIdentity)
        throw new Error('Selected Node generation changed');
    } finally { closeSync(fd); }
  }
  const probing = import.meta.url.endsWith('#probe');
  // Version probes execute on the separately validated staging FD.
  if (!probing) selectedNode();
  function check(path, fd) {
    if (!entries.has(path)) throw new Error('Unverified recovery entry: ' + path);
    const source = verifiedSource(entries.get(path), fd);
    if (fd !== undefined && path.startsWith(release + '/deploy/lan-https/bin/') &&
        /^lan-https-linux-(amd64|arm64)$/.test(path.slice((release + '/deploy/lan-https/bin/').length)))
      descriptors.set(fd, identity(fstatSync(fd, {bigint: true})));
    return source;
  }
  function deny() { throw new Error('Denied recovery executable or arguments'); }
  function safeEnvironment(environment) {
    const env = {...(environment ?? process.env)};
    delete env.LATEX_RENDERER_GENERATION_FDS;
    for (const key of Object.keys(env))
      if (/^(NODE_|LD_|MALLOC_|PYTHON|BASH_ENV$|ENV$|GLIBC_TUNABLES$|GCONV_PATH$)/.test(key) && key !== 'NODE_USE_SYSTEM_CA') delete env[key];
    env.PATH = systemPath;
    return env;
  }
  // Verified callers supply argv. Check path operands, assignment values and
  // mount fields, preserving both the logical name and the kernel's symlink
  // resolution (notably for /proc/.../exe and symlink/../ paths).
  const dockerShells = new Set(['sh', 'bash', 'env', 'dash']);
  function checkPath(value, cwd, docker, executable = false) {
    const path = value.startsWith('/') ? value : (cwd ?? process.cwd()) + '/' + value;
    function inspect(name) {
      if (/^(?:\/opt\/latex-renderer|\/usr\/local\/bin\/node|\/proc\/[^/]+\/exe)(?:\/|$)/.test(name) ||
          name === nodePath || (!executable && name === '/bin/sh') ||
          (docker && dockerShells.has(basename(name)))) deny();
    }
    inspect(resolve(path));
    try { inspect(realpathSync.native(path)); }
    catch (error) {
      if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error;
    }
  }
  function checkArgs(args, cwd, docker = false) {
    function operand(value) {
      if (docker && dockerShells.has(value)) deny();
      if (!value.includes('/') && value !== '.' && value !== '..') return;
      checkPath(value, cwd, docker);
      // A short option can consume the rest of its token, including a
      // relative path. Also handle an absolute path after grouped flags.
      if (/^-[a-zA-Z]/.test(value)) checkPath(value.slice(2), cwd, docker);
      if (/^-[a-zA-Z]{2,}\//.test(value)) checkPath(value.slice(value.indexOf('/')), cwd, docker);
    }
    for (const arg of args) {
      if (typeof arg !== 'string') deny();
      // Keep absolute paths with separators intact too. An assignment
      // such as HOME=/var/... is not a path relative to the policy cwd.
      if (arg.startsWith('/') && /[=:,]/.test(arg)) operand(arg);
      for (const field of arg.split(/[=:,]/)) {
        operand(field);
        if (/\s/.test(field)) for (const part of field.split(/\s+/)) operand(part);
      }
    }
  }
  function checkSystemctl([verb, ...args]) {
    if (verb === 'daemon-reload' && !args.length) return;
    if (verb === 'start' && args.length === 1 && /^user@[1-9][0-9]*\.service$/.test(args[0])) return;
    if (verb === 'show' && args.length === 3 && ['--property=LoadState', '--property=ActiveState'].includes(args[0]) &&
        args[1] === '--value' && args[2] === 'cloudflared.service') return;
    const flags = {
      show: [
        '--no-pager', '--value', '--property=Id', '--property=MainPID', '--property=ControlGroup',
        '--property=LoadState', '--property=ActiveState', '--property=Before', '--property=Requires',
        '--property=LoadState,ActiveState,SubState,Result,UnitFileState,MainPID',
        '--property=Id,LoadState,ActiveState,SubState,Result,UnitFileState',
        '--property=Id,LoadState,ActiveState,SubState,Result,MainPID',
      ],
      'is-active': ['--quiet'], 'is-enabled': ['--quiet'],
      enable: ['--now'], disable: ['--now'], start: ['--no-block'], stop: [], restart: [], 'try-restart': [],
    };
    if (!Object.hasOwn(flags, verb)) deny();
    let units = 0;
    for (const arg of args) {
      if (flags[verb].includes(arg)) continue;
      if (!/^latex-renderer-[a-z0-9-]+\.(?:service|socket|timer)$/.test(arg)) deny();
      units++;
    }
    if (!units) deny();
  }
  // Image Manager, engine checks and document-requirements-inventory.mjs.
  // Include the container command in each run form so find's -o and -exec
  // cannot be used as Docker options or with another entrypoint.
  const imageRef = /^[a-z0-9][a-zA-Z0-9_.:/@-]*$/;
  const scan = ['run', '--rm', '--pull=never', '--network', 'none', '--read-only',
                '--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=64m', '--entrypoint'];
  const tex = [...scan, 'find', imageRef, '/opt/texlive/2026/texmf-dist/tex', '-type', 'f'];
  const fontFormat = /^(?:%\{family\}|font\\t%\{family\}\\t%\{style\}\\t%\{charset\})\\n$/;
  const dockerForms = [
    ['info'], ['info', '--format', '{{json .SecurityOptions}}'],
    ['ps', '-a', '--format', '{{.Names}}'],
    ['pull', imageRef],
    ['image', 'inspect', imageRef],
    ['image', 'inspect', '--format', '{{.Id}}', imageRef],
    ['image', 'inspect', imageRef, '--format', '{{.Id}}'],
    ['image', 'inspect', imageRef, '--format', '{{json .}}'],
    ['image', 'ls', '--all', '--no-trunc', '--quiet'],
    ['image', 'rm', '--force', imageRef],
    ['image', 'save', '--', imageRef],
    ['info', '--format', '{{json .}}'], ['buildx', 'version'],
    ['builder', 'prune', '--force', '--filter', 'until=168h'],
    ['builder', 'prune', '--all', '--force', '--keep-storage', number],
    ['build', '--metadata-file', absolute, '--no-cache', '--pull', '--file', absolute,
     '--build-arg', /^TEXLIVE_REPOSITORY=https?:\/\/.+$/, '--build-arg', /^TEXLIVE_INSTALLER_SHA512=[a-f0-9]{128}$/,
     '--build-arg', 'TEXLIVE_PROFILE_KIND=language-neutral-maximal', '--tag', imageRef, absolute],
    [...scan, 'tlmgr', imageRef, 'info', '--only-installed', '--data', 'name'],
    [...scan, 'fc-list', imageRef, '--format', fontFormat],
    [...scan, 'find', imageRef, '/opt/texlive/2026/texmf-dist/fonts', '-type', 'f',
     '(', '-name', '*.otf', '-o', '-name', '*.ttf', ')', '-exec', 'fc-scan', '--format', fontFormat, '{}', '+'],
    [...tex, '(', '-name', '*.sty', '-o', '-name', '*.cls', '-o', '-name', '*.tex',
     '-o', '-name', '*.lua', '-o', '-name', '*.bst', ')', '-printf', '%f\\n'],
    [...tex, '-name', '*.sty', '-printf', 'package\\t%f\\n'],
    [...tex, '-name', '*.cls', '-printf', 'class\\t%f\\n'],
    [...scan, 'find', imageRef, '/opt/texlive/2026/texmf-dist/fonts', '-type', 'f',
     '-name', '*.tfm', '-printf', 'metric\\t%f\\n'],
    [...tex, '-name', '*.fd', '-printf', 'nfss\\t%f\\n'],
  ];
  function checkDocker(args, cwd) {
    checkArgs(args, cwd, true);
    const index = args[0] === '--host' && /^unix:\/\/\/run\/user\/[1-9][0-9]*\/docker\.sock$/.test(args[1]) ? 2 : 0;
    checkForms(args.slice(index), dockerForms);
  }
  // PAM or runuser can reset PATH. Rebuild the environment on the worker
  // side even when the caller passes Docker directly after "--".
  function normalizeWorkerTarget(args) {
    if (args[0] !== '-u' || args[1] !== 'latex-render-worker' || args[2] !== '--') deny();
    let index = 3;
    let assignments = [];
    if (args[index] === '/usr/bin/env') {
      index++;
      if (args[index] === '-i') index++;
      const start = index;
      while (/^(?:HOME|PATH|XDG_(?:RUNTIME_DIR|CONFIG_HOME|DATA_HOME|CACHE_HOME)|DBUS_SESSION_BUS_ADDRESS|DOCKER_(?:HOST|CONFIG)|BUILDX_CONFIG)=/.test(args[index]))
        index++;
      assignments = args.slice(start, index).filter(arg => !arg.startsWith('PATH='));
    }
    const target = args.slice(index);
    args.splice(3, index - 3, ...workerEnv, ...assignments);
    return target;
  }
  // The verified wait and restore scripts launch Docker outside Node.
  // Match both bare and absolute runuser, and never search PATH for env.
  function normalizeWorkerShell(source) {
    const prefix = 'runuser -u "$worker_user" -- ';
    const parts = source.split(prefix + 'env ');
    if (parts.some(part => /\brunuser\b/.test(part))) deny();
    return parts.join(prefix + '3<&- 4<&- 5<&- 6<&- 7<&- ' + workerEnv.join(' ') + ' ');
  }
  // Match the two production builders in full, including option boundaries.
  function sameArgs(args, expected) {
    return args.length === expected.length && args.every((arg, i) => arg === expected[i]);
  }
  function checkIngress(args) {
    const unit = args[4], path = args.at(-1);
    if (path === '/etc/latex-renderer/ingress-nginx.conf'
        ? !/^--unit=latex-renderer-ingress-(config|baseline)-check$/.test(unit)
        : !/^\/run\/latex-renderer-ingress-check-[a-zA-Z0-9]{6}\/nginx[.]conf$/.test(path) ||
          !/^--unit=latex-renderer-ingress-(staged|rollback)-check$/.test(unit)) deny();
    if (!sameArgs(args, [
      '--quiet', '--wait', '--pipe', '--collect', unit,
      ...[
        'Type=exec', 'User=latex-renderer', 'Group=latex-renderer',
        'CapabilityBoundingSet=CAP_NET_BIND_SERVICE', 'AmbientCapabilities=CAP_NET_BIND_SERVICE',
        'NoNewPrivileges=yes', 'ProtectSystem=strict', 'ProtectHome=yes', 'PrivateTmp=yes',
        'PrivateDevices=yes', 'RestrictSUIDSGID=yes', 'ProtectKernelTunables=yes',
        'ProtectKernelModules=yes', 'ProtectControlGroups=yes', 'LockPersonality=yes',
        'RuntimeMaxSec=30s', 'TimeoutStartSec=30s', 'TimeoutStopSec=5s', 'UMask=0027',
        'ReadWritePaths=/var/lib/latex-renderer/ingress /run/latex-renderer-ingress',
      ].map(value => '--property=' + value),
      '/usr/sbin/nginx', '-t', '-c', path,
    ])) deny();
  }
  function checkSetup(args) {
    const uid = /^--property=Requires=user@([1-9][0-9]*)\.service$/.exec(args[6])?.[1];
    const index = args.indexOf(localNode);
    const [entry, mode, action, image] = args.slice(index + 1);
    if (!uid || Number(uid) >= 2 ** 32 - 1 || !['classic', 'compact'].includes(mode) ||
        !['restore', 'confirm', 'replace'].includes(action) ||
        (action !== 'restore' && !/^sha256:[a-f0-9]{64}$/.test(image))) deny();
    if (!sameArgs(args, [
      '--pipe', '--wait', '--collect', '--quiet', '--service-type=exec',
      ...[
        'PartOf=latex-renderer-authentication-recovery.service', 'Requires=user@' + uid + '.service',
        'Wants=network-online.target', 'After=user@' + uid + '.service network-online.target',
        'Group=latex-renderer', 'NoNewPrivileges=no', 'ProtectHome=tmpfs',
        'BindReadOnlyPaths=/run/user/' + uid, 'PrivateTmp=yes', 'PrivateDevices=yes',
        'ProtectSystem=strict', 'ProtectKernelTunables=yes', 'ProtectKernelModules=yes',
        'ProtectControlGroups=yes', 'RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6',
        'ReadWritePaths=/etc/latex-renderer /run/latex-renderer /var/lib/latex-renderer /var/lib/latex-renderer-image-manager',
        'UMask=0077', 'JobTimeoutSec=1min', 'RuntimeMaxSec=' + (action === 'replace' ? '65min' : '5min'),
      ].map(value => '--property=' + value),
      '--setenv=NODE_USE_SYSTEM_CA=1', localNode,
      release + '/deploy/scripts/setup-runtime-recovery.mjs', mode, action,
      ...(action === 'restore' ? [] : [image]),
    ])) deny();
    checkArgs(args.slice(0, index));
    check(entry);
    return index;
  }
  function checkExec(file, args, options = {}, replace = false) {
    if (probing || options.shell || options.argv0 || typeof file !== 'string') deny();
    // v1.7.2 keeps the lock alive with a pipe. Only its literal helper
    // command may launch a shell through flock.
    if (legacy && file === '/usr/bin/flock' && sameArgs(args, [
      '--exclusive', '--nonblock', '--no-fork', '--conflict-exit-code', '75',
      '/run/latex-renderer/mutation.lock', '/bin/sh', '-c',
      "printf 'latex-renderer-mutation-lock-ready\n'; exec /usr/bin/cat >/dev/null",
    ])) return;
    const match = /^\/proc\/self\/fd\/(\d+)$/.exec(file);
    if (!match) checkPath(file, options.cwd, false, true);
    if (file === '/bin/sh') {
      const [flag, source, script, ...rest] = args;
      if (flag !== '-c' || !shells.has(script) || shells.get(script) !== source) deny();
      checkArgs(rest, options.cwd);
      selectedNode();
      return;
    }
    if (file === '/usr/bin/setfacl' && args.length === 3 && args[0] === '--set' &&
        /^u::r--,(?:u:\d+:r--,)?g::---,m::r--,o::---$/.test(args[1]) && args[2] === '/proc/self/fd/3') return;
    if (file === '/usr/bin/python3') {
      if (args.slice(0, 4).join(' ') !== '-I -B -S -c' ||
          args[4] !== check(release + '/deploy/scripts/renderer-project-quota.py').toString()) deny();
      return checkArgs(args.slice(5), options.cwd);
    }
    if (file === '/usr/bin/docker') return checkDocker(args, options.cwd);
    checkArgs(args, options.cwd);
    if (match) {
      // spawn remaps the parent's verified descriptor to a child stdio slot.
      const fd = replace ? Number(match[1]) : options.stdio?.[Number(match[1])];
      if (!descriptors.has(fd) || descriptors.get(fd) !== identity(fstatSync(fd, {bigint: true}))) deny();
      descriptors.delete(fd);
      return;
    }
    if (file === '/usr/bin/systemctl') return checkSystemctl(args);
    if (Object.hasOwn(systems, file)) return checkForms(args, systems[file]);
    if (file === '/usr/bin/flock' &&
        /^(?:(?:--shared|--exclusive) --nonblock --conflict-exit-code 75|--exclusive --timeout 10) 3$/.test(args.join(' ')))
      return;
    if (file === '/usr/sbin/runuser') {
      const [command, ...dockerArgs] = normalizeWorkerTarget(args);
      if (command === '/usr/bin/docker' && sameArgs(dockerArgs, ['image', 'load'])) return;
      if (command === '/usr/bin/docker') return checkDocker(dockerArgs, options.cwd);
    }
    if (file === '/usr/bin/systemd-run') return checkIngress(args);
    deny();
  }

  // All asynchronous APIs, including execFile and fork, converge here.
  // The runuser dispatcher consumes its one internal launch synchronously.
  let internalArgs;
  ChildProcess.prototype.spawn = function(options) {
    const [argv0, ...args] = options.args;
    if (legacy) options = legacyOptions(options.file, args, options);
    if (internalArgs && options.file === '/usr/sbin/runuser' && sameArgs(args, internalArgs)) {
      internalArgs = undefined;
    } else {
      if (argv0 !== options.file) deny();
      checkExec(options.file, args, options);
    }
    return withShellPins(options.file, options, pinned => {
      // Node serialized the environment before the descriptor remap.
      const envPairs = Object.entries(pinned.env).filter(([, value]) => value !== undefined)
        .map(([key, value]) => key + '=' + value);
      return originalSpawn.call(this, {...pinned, args: [argv0, ...args], envPairs});
    });
  };
  for (const [name, original] of Object.entries({execFileSync, spawnSync})) {
    childProcess[name] = (file, args, options) => {
      if (!Array.isArray(args)) { options = args; args = []; }
      if (file === '/usr/sbin/runuser') args = [...args];
      if (legacy && !probing) {
        options = legacyOptions(file, args, options);
        if (name === 'execFileSync') return legacyExec(file, args, options);
        if (refreshRoot && typeof file === 'string' && file.startsWith(refreshRoot))
          return runRecovery.probeVersion(file, args);
      }
      checkExec(file, args, options);
      return withShellPins(file, options, pinned => original(file, args, pinned));
    };
  }
  childProcess.execSync = deny;
  process.execve = (file, args, env) => {
    if (args[0] !== file) deny();
    if (legacy) {
      // v1.7.4 closes the binary after its package check. Reopen against
      // the original manifest and execute only the verified descriptor.
      if (!['x64', 'arm64'].includes(process.arch)) deny();
      const arch = process.arch === 'x64' ? 'amd64' : 'arm64';
      if (!import.meta.url.endsWith('#runuser') || process.argv[1] !== release + '/deploy/lan-https/cli.mjs' ||
          file !== release + '/deploy/lan-https/bin/lan-https-linux-' + arch ||
          !sameArgs(process.argv.slice(2), ['client', ...args.slice(1)])) deny();
      checkForms(args.slice(1), [['keyless-check', '--config', keylessConfig]]);
      const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        check(file, fd);
        const executable = '/proc/self/fd/' + fd;
        checkExec(executable, args.slice(1), {}, true);
        return execve(executable, args.with(0, executable), safeEnvironment(env));
      } finally { closeSync(fd); }
    }
    const operands = args.slice(1);
    checkExec(file, operands, {}, true);
    return execve(file, [file, ...operands], safeEnvironment(env));
  };
  syncBuiltinESMExports();

  // The Image Manager spawns the checked shell tuples asynchronously.
  // Bind their node() function to the running executable through fd 3.
  function withShellPins(file, options, run) {
    const env = safeEnvironment(options?.env);
    if (file !== '/bin/sh') return run({...options, env});
    const stdio = options?.stdio ?? 'pipe';
    const io = Array.isArray(stdio) ? stdio : [stdio, stdio, stdio];
    if (io.length !== 3) deny();
    const fd = openSync('/proc/self/exe', constants.O_RDONLY);
    try { return run({...options, env, stdio: pinnedStdio(env, [...io, fd])}); }
    finally { closeSync(fd); }
  }
  // Node closes extra descriptors by default. Carry the generation
  // descriptions explicitly through root recovery execs, never runuser.
  function pinnedStdio(env, stdio) {
    const locks = process.env.LATEX_RENDERER_GENERATION_FDS?.split(',').map(Number) ?? [];
    if (locks.length) env.LATEX_RENDERER_GENERATION_FDS = locks.map((_, i) => stdio.length + i).join(',');
    return [...stdio, ...locks];
  }
  function rejectIncludes(source) {
    // Keep comments and check both physical and joined lines since # can also be part of a word.
    const sourcing = /(?:(?:^|[;|&(){`#])\s*|\b(?:then|do|else|if|elif|while|until|time|exec|command|builtin)\s+|!\s+)(?:\.|source)(?=[\s;|&()<>`]|$)/m;
    for (const text of [source, source.replace(/\\\n/g, '')]) {
      if (sourcing.test(text.replace(/['"\\]/g, '')))
        throw new Error('Unsupported recovery shell include');
    }
  }
  function runRecovery(args, options, command = '/proc/self/exe') {
    if (!release || options.shell || options.argv0) deny();
    options = {...options, cwd: '/'};
    const {stdio, ...rest} = options;
    const outputs = Array.isArray(stdio) ? stdio.slice(1) : [stdio, stdio];
    const env = safeEnvironment(options.env);
    selectedNode();
    let argv;
    if (command === '/bin/sh') {
      const [script, ...flags] = args;
      if (!['wait-rootless-docker.sh', 'configure-renderer-storage-acl.sh', 'restore-managed-runtime.sh']
          .some(name => script === release + '/deploy/scripts/' + name)) deny();
      let source = check(script).toString();
      rejectIncludes(source);
      source = normalizeWorkerShell(source);
      if (!script.endsWith('/restore-managed-runtime.sh'))
        return execFileSync(command, ['-c', source, script, ...flags], {...options, env});
      if (legacy) {
        // Only v1.7.4 enters restore during recovery. Route its manager
        // through the preload, without accepting Node options from renderer.env.
        env.IMAGE_MANAGER_REPO_ROOT = release;
        source = source.replace('/usr/local/bin/node --env-file-if-exists="$renderer_env"', '/proc/self/fd/3 "$0"')
                       .replace('/usr/local/bin/node --input-type=module', '/proc/self/fd/3 --input-type=module');
        if (source.includes('/usr/local/bin/node')) deny();
      } else if (entries.get(script)[1] ===
                 'a23991e06523902df5ba7ae7de35083e7e92b24ac8b1aa7a4205b488b8d8cfd1') {
        // v1.7.5–v1.7.8 have the same guarded interface, but predate
        // the descriptor spelling. Extend only that exact verified script.
        source = source.replace('/host-runtime/bin/node) ;;', '/host-runtime/bin/node|/proc/self/fd/3) ;;');
      }
      const fd = openSync('/proc/self/exe', constants.O_RDONLY);
      try {
        const onlyCheck = flags[0] === '--check-initial-image';
        if (!onlyCheck) check(release + '/deploy/scripts/image-manager.mjs');
        return execFileSync(command, ['-c', source, preload + '#recovery', ...(legacy ? [] : ['/proc/self/fd/3']), ...flags], {
          ...rest, env, input: onlyCheck ? undefined : manifest, stdio: pinnedStdio(env, ['pipe', ...outputs, fd]),
        });
      } finally { closeSync(fd); }
    } else if (command === '/usr/bin/systemd-run') {
      const index = checkSetup(args);
      // PID 1 starts a new trust boundary. Bind the fresh snapshot to
      // this boot command, without taking executable code from stdin.
      return execFileSync(command, [
        ...args.slice(0, index), '--property=ReadWritePaths=/opt/latex-renderer/generation-locks',
        unsetEnvironment, ...clean, '/usr/bin/python3', '-I', '-B', '-S', guard,
        'recovery-runtime', release, nodeIdentity, createHash('sha256').update(manifest).digest('hex'),
        ...args.slice(index + 2),
      ], {...options, env});
    } else {
      if (command !== '/proc/self/exe' || !args[0]?.startsWith(release + '/deploy/') ||
          !args[0].endsWith('.mjs')) deny();
      check(args[0]);
      argv = [preload + '#recovery', ...args];
    }
    return execFileSync(command, argv, {
      ...rest, env, input: manifest, stdio: pinnedStdio(env, ['pipe', ...outputs]),
    });
  }
  runRecovery.queueFinish = (source) => {
    if (!release || source !== release) deny();
    return execFileSync('/usr/bin/systemd-run', [
      '--unit=latex-renderer-authentication-recovery-finish', '--no-block', '--collect',
      '--property=After=latex-renderer-authentication-recovery.service',
      '--property=Requires=latex-renderer-authentication-recovery.service',
      '--setenv=NODE_USE_SYSTEM_CA=1', '--setenv=LATEX_RENDERER_RECOVERY_RELEASE=' + release,
      '/usr/bin/false',
    ], {timeout: 10000, stdio: 'ignore', env: safeEnvironment()});
  };
  runRecovery.openGitHubCli = async (environment) => {
    const {resolveGitHubCli, captureGitHubCli, githubCliEnvironment} =
      await import(pathToFileURL(release + '/deploy/scripts/github-cli.mjs'));
    // Each probe and the final verifier use a separate one-shot approval.
    const approve = ({fd}) => descriptors.set(fd, identity(fstatSync(fd, {bigint: true})));
    // v1.7.5–v1.7.8 supply their private environment only to the final
    // verifier. Give the two probes disposable state of their own.
    const state = environment === undefined ? await fs.mkdtemp(path.join(tmpdir(), 'gh-probe-')) : null;
    let gh;
    try {
      gh = await resolveGitHubCli(state ? await githubCliEnvironment(state) : environment, {
        async capture(candidate, args, env) {
          approve(candidate);
          try { return await captureGitHubCli(candidate, args, env); }
          finally { descriptors.delete(candidate.fd); }
        },
      });
    } finally {
      if (state) {
        try { await fs.rm(state, {recursive: true, force: true}); }
        catch (error) { await gh?.close(); throw error; }
      }
    }
    approve(gh);
    return {...gh, close() { descriptors.delete(gh.fd); return gh.close(); }};
  };
  // Only the five Image Manager scripts can produce an approved sh -c tuple.
  runRecovery.shellArgs = ([script, ...flags]) => {
    const directory = release + '/deploy/scripts/';
    let source = check(script).toString();
    if (!['build-language-runtime.sh', 'generate-texlive-profile.sh', 'resolve-texlive-snapshot.sh',
          'smoke-test-renderer-basic.sh', 'smoke-test-renderer-engines.sh']
        .some(name => script === directory + name)) deny();
    if (script === directory + 'resolve-texlive-snapshot.sh') {
      if (process.env.TEXLIVE_CI_MIRROR_HOST) throw new Error('CI snapshot resolution is unavailable during recovery');
      // Drop the CI-only pathname exec even if a later caller changes the environment.
      source = source.replace(/^if \[ -n "\$\{TEXLIVE_CI_MIRROR_HOST:-\}" \]; then\n[^\n]+\n  exec node [^\n]+\nfi$/m, '');
      if (source.includes('TEXLIVE_CI_MIRROR_HOST')) deny();
    }
    if (script.startsWith(directory + 'smoke-test-')) {
      const parts = source.split('. "$repo_root/deploy/scripts/smoke-container.sh"');
      if (parts.length !== 2) throw new Error('Unsupported smoke container include');
      source = 'node() { /proc/self/fd/3 "$@"; }\n' +
        parts.join(check(directory + 'smoke-container.sh').toString());
    }
    rejectIncludes(source);
    shells.set(script, source);
    return ['-c', source, script, ...flags];
  };
  // Keep invitations and passwords on stdin, separate from the manifest.
  runRecovery.spawnAsUser = (args, options) => {
    if (!release || options.shell || options.argv0) deny();
    const [flag, user, separator, launcher, entry, ...flags] = args;
    if (user === 'latex-render-worker') {
      args = [...args];
      checkArgs(args);
      const target = normalizeWorkerTarget(args);
      if (target.length !== 4 || target[0] !== '/usr/bin/systemctl' || target[1] !== '--user' ||
          !['start', 'enable', 'disable'].includes(target[2]) || target[3] !== 'docker.service') deny();
      return execFileSync('/usr/sbin/runuser', args, {...options, cwd: '/', env: safeEnvironment(options.env)});
    }
    if (flag !== '-u' || user !== 'latex-renderer' || separator !== '--' ||
        launcher !== localNode ||
        ![release + '/deploy/lan-https/cli.mjs', release + '/deploy/scripts/server-setup-owner.mjs'].includes(entry))
      throw new Error('Invalid recovery child');
    check(entry);
    const lan = entry.endsWith('/deploy/lan-https/cli.mjs');
    if (legacy) {
      const config = '/etc/latex-renderer/lan-https-client.json';
      checkForms(flags, lan ? [
        ['client', 'init', '--config', config],
        ['client', 'set-invitation', '--config', config],
        ['client', 'keyless-check', '--config', keylessConfig],
      ] : [[]]);
    }
    const records = [...entries.values()].filter(([path]) => path.startsWith(release + '/') && (
      !lan || path.startsWith(release + '/deploy/lan-https/') ||
      path === release + '/deploy/scripts/is-main-module.mjs' ||
      path.startsWith(release + '/packages/server-setup-core/src/')
    ));
    const fd = openSync('/proc/self/exe', constants.O_RDONLY);
    try {
      internalArgs = [flag, user, separator, ...clean, '/proc/self/fd/4', preload + '#runuser', entry, ...flags];
      const child = spawn('/usr/sbin/runuser', internalArgs,
        {...options, cwd: '/', env: safeEnvironment(options.env), stdio: [...options.stdio, 'pipe', fd]});
      child.stdio[3]?.on('error', () => child.kill('SIGKILL')).end(JSON.stringify(records));
      return child;
    } finally {
      internalArgs = undefined;
      closeSync(fd);
    }
  };
  runRecovery.source = check;
  runRecovery.execSystem = childProcess.execFileSync;
  runRecovery.spawnSystem = spawn;
  // Refresh must still test the candidate after assertTrustedTree, before
  // publishing it. Bind its Node FD and snapshot its Corepack package. This
  // child may only print the version, never dispatch further commands.
  if (refreshRoot) runRecovery.probeVersion = (node, args) => {
    const root = node.slice(0, -'/bin/node'.length);
    const corepack = root + '/corepack/dist/corepack.js';
    if (!root.startsWith(refreshRoot) || node !== root + '/bin/node' ||
        !/^(?:\.runtime-stage-[A-Za-z0-9]{6}|node-[0-9.]+-corepack-[0-9.]+)$/.test(root.slice(refreshRoot.length)) ||
        !(args.length === 1 || (args.length === 2 && args[0] === corepack)) || args.at(-1) !== '--version') deny();
    const records = [];
    if (args.length === 2) {
      const directory = root + '/corepack/';
      for (const name of readdirSync(directory, {recursive: true})) {
        if (!/[.](?:mjs|cjs|js|json)$/.test(name)) continue;
        const path = directory + name;
        const info = statSync(path, {bigint: true});
        const digest = createHash('sha256').update(readFileSync(path)).digest('hex');
        records.push([path, digest, String(info.dev), String(info.ino)]);
      }
      if (!records.some(([path]) => path === corepack)) deny();
    }
    const fd = openSync(node, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = fstatSync(fd);
      if (!info.isFile() || info.uid !== 0 || info.mode & 0o022) deny();
      return spawnSync('/proc/self/fd/3', records.length ? [preload + '#probe', ...args] : args, {
        cwd: '/', env: {PATH: '/usr/bin:/bin', LANG: 'C.UTF-8'},
        timeout: 10000, maxBuffer: 65536, encoding: 'utf8',
        input: JSON.stringify(records), stdio: ['pipe', 'pipe', 'pipe', fd],
      });
    } finally { closeSync(fd); }
  };
  function legacyOptions(file, args, options = {}) {
    if (options.shell || options.argv0) deny();
    let cwd = '/';
    // prepare-renderer-output pins the pool before operating on ".".
    // Never reinterpret those operations relative to the guard's cwd.
    if (['/usr/bin/chattr', '/usr/bin/lsattr', '/usr/bin/setfacl'].includes(file) && args.at(-1) === '.') {
      const prefix = '/proc/' + process.pid + '/fd/';
      cwd = options.cwd;
      if (typeof cwd !== 'string' || !cwd.startsWith(prefix) || !/^[1-9]\d*$/.test(cwd.slice(prefix.length))) deny();
      const info = statSync(cwd);
      if (!info.isDirectory() || info.uid !== 0 || realpathSync.native(cwd) === '/') deny();
      checkPath(cwd, '/', false);
    } else if (options.cwd && options.cwd !== '/') deny();
    return {...options, cwd, env: safeEnvironment(options.env)};
  }
  function legacyExec(file, args, options) {
    const scripts = release + '/deploy/scripts/';
    const [entry, ...flags] = args;
    const image = /^sha256:[a-f0-9]{64}$/;
    if (file === process.execPath &&
        (entry === scripts + 'configure-authentication.mjs' || entry === scripts + 'server-setup-recovery.mjs')) {
      if (entry === scripts + 'configure-authentication.mjs')
        checkForms(flags, [['--recover-before-start'], ['--recover-activation']]);
      else checkForms(flags, [[], ['--finish-ingress-activation']]);
      return runRecovery(args, options);
    }
    if (file === localNode) {
      if (refreshRoot && sameArgs(args, ['--version'])) {
        selectedNode();
        return execFileSync('/proc/self/exe', args, options);
      }
      if (entry === scripts + 'updater-transport.mjs') checkForms(flags, [['check']]);
      else if (entry === scripts + 'prepare-renderer-output.mjs') checkForms(flags, [['--install-tools']]);
      else if (entry === scripts + 'image-manager.mjs') {
        checkForms(flags, [['--prepare-initial-runtime', image]]);
        options.env.IMAGE_MANAGER_REPO_ROOT = release;
      } else deny();
      return runRecovery(args, options);
    }
    if (file === '/bin/sh') {
      if (refreshRoot && sameArgs(args, [current + '/deploy/scripts/wait-update-manager-socket.sh'])) {
        const script = scripts + 'wait-update-manager-socket.sh';
        return execFileSync(file, ['-c', check(script).toString(), script], options);
      }
      if (entry === scripts + 'wait-rootless-docker.sh') checkForms(flags, [[]]);
      else if (entry === scripts + 'configure-renderer-storage-acl.sh')
        checkForms(flags, [['/var/lib/latex-renderer/storage', '/etc/latex-renderer/renderer.env']]);
      else if (entry === scripts + 'restore-managed-runtime.sh')
        checkForms(flags, [['--cold'], ['--confirm-initial-image', image], ['--check-initial-image', image]]);
      else deny();
      return runRecovery(args, options, file);
    }
    if (file === '/usr/bin/systemd-run') {
      const finish = [
        '--unit=latex-renderer-authentication-recovery-finish', '--no-block', '--collect',
        '--property=After=latex-renderer-authentication-recovery.service',
        '--property=Requires=latex-renderer-authentication-recovery.service', '--setenv=NODE_USE_SYSTEM_CA=1',
      ];
      if (entry === finish[0]) {
        checkForms(args, [
          [...finish, localNode, current + '/deploy/scripts/configure-authentication.mjs', '--recover-activation'],
          [...finish, localNode, current + '/deploy/scripts/server-setup-recovery.mjs', '--finish-ingress-activation'],
        ]);
        return execFileSync(file, [...finish, '--setenv=LATEX_RENDERER_RECOVERY_RELEASE=' + release,
          '/usr/bin/python3', '-I', '-B', '-S', guard, 'host-boot', 'finish'], options);
      }
      if (entry === '--pipe') return runRecovery(args, options, file);
    }
    if (file === '/usr/bin/python3' && entry === '-I' && flags[0] === scripts + 'renderer-project-quota.py') {
      checkForms(flags.slice(1), [['read', absolute], ['client']]);
      args = ['-I', '-B', '-S', '-c', check(flags[0]).toString(), ...flags.slice(1)];
    }
    if (file === '/usr/sbin/runuser' && args[1] === 'latex-render-worker') {
      if (normalizeWorkerTarget(args)[0] === '/usr/bin/systemctl') return runRecovery.spawnAsUser(args, options);
    }
    checkExec(file, args, options);
    return execFileSync(file, args, options);
  }
  if (legacy && !probing) {
    // Keep the published lock owner and journal-free fast path. The installed
    // boot module selects those paths only in the absence of runRecovery.
    const {join} = path;
    const {realpath} = fs;
    fs.realpath = (name, ...args) => realpath(name === current ? release : name, ...args);
    path.join = (...parts) => {
      if (parts[0] === current && parts[1]?.startsWith('deploy/')) parts[0] = release;
      return join(...parts);
    };
    childProcess.spawn = (file, args, options) => {
      if (file === '/usr/sbin/runuser' && args[1] === 'latex-renderer')
        return runRecovery.spawnAsUser(args, legacyOptions(file, args, options));
      return spawn(file, args, options);
    };
    syncBuiltinESMExports();
  } else if (!probing) globalThis[Symbol.for('latex-renderer.runRecovery')] = runRecovery;
}
"""


def module_manifest(trees):
    manifest = []
    for tree in trees:
        for path, digest in tree.digests.items():
            # Release archives and build artifacts are checked by revalidate,
            # but must neither consume Node heap nor be importable as code.
            if tree.release and not path.startswith(tree.root + "/renderer/") and not path.endswith((
                ".mjs", ".cjs", ".js", ".json", "/packages/database/src/storage-file.ts", "/packages/shared/src/locale.ts",
                ".sh", "/deploy/scripts/renderer-project-quota.py",
                "/deploy/lan-https/bin/lan-https-linux-amd64", "/deploy/lan-https/bin/lan-https-linux-arm64",
            )):
                continue
            device, inode = tree.versions[path][0]
            manifest.append([path, digest, str(device), str(inode)])
    if trees and not manifest:
        raise ValueError("Empty verified module manifest")
    return manifest


def encode_manifest(manifest, *, publication=False):
    data = json.dumps(manifest, separators=(",", ":")).encode()
    encoded = base64.b64encode(zlib.compress(data)).decode()
    # Reserve room for the preload, service arguments and environment. Publication
    # also leaves space for the installed boot policy and bootstrap modules.
    limit = min(1024 * 1024, os.sysconf("SC_ARG_MAX") - 128 * 1024)
    if len(encoded) + (64 * 1024 if publication else 0) > limit:
        raise ValueError("Recovery manifest exceeds the host launch size limit")
    return encoded


class IngressOperation(Enum):
    """Internal admission decisions. No CLI or environment decoder."""

    STOPPED = "recover-stopped"
    ONLINE = "recover-online"
    APPLY = "apply"


_NO_INGRESS = object()
_INGRESS_SLOT = 3


class _IngressLoan(NamedTuple):
    operation: IngressOperation
    owner: int
    device: str
    inode: str
    gid: str
    ctime: str
    flock: str
    health: tuple = ()


def _ingress_identity(fd, operation, owner, health=()):
    if health and operation not in (IngressOperation.STOPPED, IngressOperation.ONLINE):
        raise ValueError("Invalid post-start operation")
    if type(operation) is not IngressOperation:
        raise ValueError("Invalid ingress owner")
    return _IngressLoan(operation, owner, *_ingress_lock_identity(fd), health)


def _ingress_lock_identity(fd):
    if type(fd) is not int or fd < 3 or os.geteuid() != 0:
        raise ValueError("Invalid ingress owner")
    with open_sealed(MUTATION_PATH) as (_, checked):
        info = os.fstat(fd)
        flags = fcntl.fcntl(fd, fcntl.F_GETFL)
        if (not os.path.samestat(info, os.fstat(checked)) or info.st_nlink != 1 or
                stat.S_IMODE(info.st_mode) != 0o440 or flags & (os.O_PATH | os.O_ACCMODE)):
            raise ValueError("Unverified ingress descriptor")
        # fdinfo describes this open file description, even when a short-lived
        # flock helper acquired it. A second open of the same inode is insufficient.
        with open(f"/proc/self/fdinfo/{fd}", encoding="ascii") as status:
            locks = [line for line in status if line.startswith("lock:")]
        lock = re.fullmatch(r"lock:\s+\d+: FLOCK\s+ADVISORY\s+WRITE\s+-?\d+\s+([\da-fA-F]+):([\da-fA-F]+):(\d+)\s+0\s+EOF\n",
                            locks[0]) if len(locks) == 1 else None
        if (not lock or (int(lock[1], 16), int(lock[2], 16), int(lock[3])) !=
                (os.major(info.st_dev), os.minor(info.st_dev), info.st_ino) or
                file_version(os.fstat(fd)) != file_version(info)):
            raise ValueError("Missing exclusive ingress flock")
        return (str(info.st_dev), str(info.st_ino), str(info.st_gid),
                str(info.st_ctime_ns), locks[0].rstrip("\n"))


def ingress_snapshot(trees, operation, encoded, loan=_NO_INGRESS):
    if type(operation) is not IngressOperation or len(trees) != 2:
        raise ValueError("Expected one admitted ingress operation and two snapshots")
    host, release = trees
    if (host.release is not False or host.root != SERVER or release.release is not True or not release.root or
            release_links(APP)[APP + "/current"](release.root) != release.root):
        raise ValueError("Expected separate ingress host and release snapshots")
    for tree in trees:
        for path in tree.digests:
            components(path)
            if not path.startswith(tree.root + "/"):
                raise ValueError("Module outside ingress snapshot")
    scripts = SERVER + "/deploy/scripts/"
    entry = release.root + "/deploy/scripts/ingress-reload-entry.mjs"
    if (entry not in release.digests or any(scripts + name + ".mjs" not in host.digests for name in (
            "ingress-preload", "ingress-runtime-host", "ingress-runtime", "ingress-runtime-commands",
            "ingress-candidate-host", "ingress-runtime-checks", "mutation-lock"))):
        raise ValueError("Incomplete ingress snapshot")
    # The ordinary loader transports compressed manifest parts in the
    # environment. Pin their contents in the preload before opening any file.
    digest = hashlib.sha256(encoded.encode()).hexdigest()
    # Unit files are outside the ordinary module manifest. Bind these data
    # files to the same direct release as the entry, without importing them.
    assets = {}
    if operation is IngressOperation.STOPPED and loan is not _NO_INGRESS:
        unit = release.root + "/deploy/systemd/latex-renderer-ingress.service"
        if unit not in release.digests:
            raise ValueError("Missing selected ingress unit")
        device, inode = release.versions[unit][0]
        assets["ingress"] = [unit, release.digests[unit], str(device), str(inode)]
    if operation in (IngressOperation.ONLINE, IngressOperation.APPLY):
        for key, name in (
                ("ingress", "systemd/latex-renderer-ingress.service"),
                ("front", "systemd/latex-renderer-lan-https.service"),
                ("manifest", "lan-https/binaries.json"),
                ("amd64", "lan-https/bin/lan-https-linux-amd64"),
                ("arm64", "lan-https/bin/lan-https-linux-arm64")):
            path = release.root + "/deploy/" + name
            if path in release.digests:
                device, inode = release.versions[path][0]
                assets[key] = [path, release.digests[path], str(device), str(inode)]
    inherited = None
    if loan is not _NO_INGRESS:
        if (type(loan) is not _IngressLoan or loan.operation is not operation or
                loan.owner != os.getppid() or
                loan != _ingress_identity(_INGRESS_SLOT, operation, os.getppid(), loan.health)):
            raise ValueError("Invalid inherited ingress admission")
        inherited = dict(loan._asdict(), operation=operation.value, pid=os.getpid())
    return (f"const admitted = {json.dumps(operation.value)}, hostScripts = {json.dumps(scripts)}, "
            f"ingressLoan = {json.dumps(inherited)}, "
            f"selectedAssets = {json.dumps(assets)}, "
            f"releaseEntry = {json.dumps(entry)}, ingressDigest = '{digest}';\n")


INGRESS_MANIFEST = """
if (new URL(import.meta.url).hash ||
    createHash('sha256').update(Array.from({length: manifestParts},
      (_, i) => process.env['LATEX_RENDERER_MANIFEST_' + i]).join('')).digest('hex') !== ingressDigest)
  throw new Error('Invalid ingress snapshot');
"""


INGRESS_PRELOAD = """
// The dedicated preload is the whole operation. Never continue into a
// second main script, including after a failed import or a revoked call.
const finish = process.reallyExit.bind(process);
let completion;
try {
  const entry = pathToFileURL(releaseEntry).href;
  const releaseRoot = new URL('../../', entry).href;
  const host = name => pathToFileURL(hostScripts + name + '.mjs').href;
  let loadingRelease = false;
  registerHooks({
    resolve(specifier, context, next) {
      const result = next(specifier, context);
      if (!isBuiltin(result.url) &&
          (!sources.has(result.url) || !result.url.endsWith('.mjs') ||
           result.url.startsWith(releaseRoot) !== loadingRelease))
        throw new Error('Outside active ingress snapshot');
      return result;
    }
  });
  const {runIngressPreload} = await import(host('ingress-preload'));
  if (ingressLoan !== null) {
    for (const stamp of ingressLoan.health) Object.freeze(stamp);
    Object.freeze(ingressLoan.health);
    Object.freeze(ingressLoan);
  }
  const stoppedLoan = ingressLoan !== null && admitted === 'recover-stopped';
  const completing = ingressLoan?.health.length > 0 && !stoppedLoan;
  const result = await runIngressPreload(admitted, async () => {
    const {prepareIngress, stoppedBootProtocol, onlineBootProtocol} = await import(host('ingress-runtime-host'));
    if (stoppedLoan && stoppedBootProtocol !== 2) throw new Error('Incompatible ingress provider');
    if (completing && (admitted !== 'recover-online' || onlineBootProtocol !== 2))
      throw new Error('Incompatible post-start provider');
    const context = await (ingressLoan === null ? prepareIngress(admitted) : prepareIngress(admitted, ingressLoan));
    if (completing) completion = context;
    return context;
  }, async () => {
    loadingRelease = true;
    return import(entry);
  }, {
    ingressUnit: () => verifiedSource(selectedAssets.ingress).toString('utf8'),
    frontUnit: () => verifiedSource(selectedAssets.front).toString('utf8'),
    manifest: selectedAssets.manifest?.[0],
    manifestBytes: () => verifiedSource(selectedAssets.manifest),
    amd64: selectedAssets.amd64,
    arm64: selectedAssets.arm64,
  }, ingressLoan);
  if (stoppedLoan && result !== 'pending-health' && result !== 'unchanged')
    throw new Error('Unverified stopped recovery');
  if (completing && result !== 'committed' && result !== 'restored')
    throw new Error('Unverified post-start recovery');
} catch {
  // Report a fixed refusal only. Never forward a child error or journal bytes.
  finish(completion?.invalidContinuity?.() === true ? 78 : 1);
}
finish(0);
"""


@contextmanager
def snapshot_option(trees, *, action=None, policy_path=None, guarded_node=None, environment=None, legacy_release=None,
                    ingress=_NO_INGRESS, ingress_loan=_NO_INGRESS):
    if ingress_loan is not _NO_INGRESS and ingress is _NO_INGRESS:
        raise ValueError("Missing inherited ingress operation")
    if ingress is not _NO_INGRESS:
        if not trees or any(value is not None for value in (action, policy_path, guarded_node, legacy_release)):
            raise ValueError("Ingress requires an exclusive snapshot dispatch")
        if environment is None or any(name.startswith(("LD_", "NODE_")) and name != "NODE_USE_SYSTEM_CA"
                                      for name in environment):
            raise ValueError("Expected a clean ingress environment")
    manifest = module_manifest(trees)
    if not manifest:
        yield []
        return
    recovery = guarded_node is not None
    encoded = encode_manifest(manifest)
    admission = ingress_snapshot(trees, ingress, encoded, ingress_loan) if ingress is not _NO_INGRESS else None
    parts = [encoded[i:i + 98304] for i in range(0, len(encoded), 98304)]
    for index, part in enumerate(parts):
        environment[f"LATEX_RENDERER_MANIFEST_{index}"] = part
    source = f"const manifestParts = {len(parts)}, recovery = {json.dumps(recovery)};\n"
    if admission:
        source += admission + INGRESS_MANIFEST
    source += SNAPSHOT_LOADER
    if admission:
        source += INGRESS_PRELOAD
    if recovery:
        node, node_fd, entry = guarded_node
        refresh = APP + "/host-runtime/" if entry.endswith("/refresh-host-runtime.mjs") else None
        device, inode = identity(os.fstat(node_fd))
        release = legacy_release or next((tree.root for tree in trees if tree.release), "")
        source += (f"const legacy = {json.dumps(legacy_release is not None)}, systemPath = {json.dumps(SYSTEM_PATH)}, "
                   f"current = {json.dumps(APP + '/current')}, "
                   f"guard = {json.dumps(LIBEXEC + '/privileged-runtime.py')}, unsetEnvironment = {json.dumps(BUILD_UNSET)}, "
                   f"nodePath = {json.dumps(node)}, nodeIdentity = '{device}:{inode}', "
                   f"release = {json.dumps(release)}, refreshRoot = {json.dumps(refresh)};\n" + RECOVERY_DISPATCH)
    if action:
        # The refresh probe reuses this preload with its own Corepack-only
        # manifest. Collection policy belongs exclusively to the parent.
        source += (f"\nif (!recovery || !new URL(import.meta.url).hash) {{\n"
                   f"  const policy = await import(pathToFileURL({json.dumps(policy_path)}));\n"
                   f"  await policy.installDispatch({json.dumps(action)}, {json.dumps(APP)}, "
                   f"{json.dumps(LIBEXEC)}, sources, manifest);\n}}")
    yield ["--import=data:text/javascript;base64," + base64.b64encode(source.encode()).decode()]


class GenerationBusy(Exception):
    """A collector holds the generation. Retrying needs no host repair."""


@contextmanager
def generation_lock(path):
    """Pin one canonical generation independently of host mutation."""
    directory = APP + "/generation-locks"
    name = hashlib.sha256(os.fsencode(path)).hexdigest() + ".lock"
    with open_sealed(path, stat.S_ISDIR) as (_, generation):
        with open_sealed(APP, stat.S_ISDIR) as (_, parent):
            if not has_entry(parent, "generation-locks"):
                try:
                    os.mkdir("generation-locks", 0o755, dir_fd=parent)
                    os.chmod("generation-locks", 0o755, dir_fd=parent)
                except FileExistsError:
                    pass
        with open_sealed(directory, stat.S_ISDIR) as (_, parent):
            if not has_entry(parent, name):
                try:
                    fd = os.open(name, FILE_FLAGS | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=parent)
                except FileExistsError:
                    pass
                else:
                    try:
                        os.fchmod(fd, 0o600)
                    finally:
                        os.close(fd)
        with open_sealed(directory + "/" + name) as (_, lock):
            if os.fstat(lock).st_nlink != 1:
                raise ValueError("Expected a dedicated generation lock")
            if stat.S_IMODE(os.fstat(lock).st_mode) != 0o600:
                os.fchmod(lock, 0o600)
            deadline = time.monotonic() + 5
            while True:
                try:
                    fcntl.flock(lock, fcntl.LOCK_SH | fcntl.LOCK_NB)
                    break
                except BlockingIOError:
                    if time.monotonic() >= deadline:
                        raise GenerationBusy(f"Timed out waiting for generation lock on {path}. Retry the operation.")
                    time.sleep(0.05)
            with open_sealed(path, stat.S_ISDIR) as (_, current):
                if identity(os.fstat(current)) != identity(os.fstat(generation)):
                    raise ValueError("Selected generation changed during validation")
            yield lock


def generations(paths):
    selected = set()
    for path in paths:
        if not path or not path.startswith(APP + "/"):
            continue
        parts = path[len(APP)+1:].split("/")
        if parts[0] == "legacy-tools" and len(parts) >= 2:
            size = 2
        elif parts[0] == "host-runtime":
            size = 2 if len(parts) > 1 and GENERATION.fullmatch(parts[1]) else 1
        elif parts[0] == "releases" and len(parts) >= 2:
            size = 2
        elif parts[:2] == ["updater", "slots"] and len(parts) >= 3:
            size = 3
        else:
            continue
        selected.add(APP + "/" + "/".join(parts[:size]))
    return sorted(selected)


class GenerationPins(ExitStack):
    """One launch owns its selections from resolution through exec or child exit."""
    def __init__(self):
        super().__init__()
        self.locks = {}
        self.admission = ()

    def pin(self, *paths):
        for root in generations(paths):
            if root not in self.locks:
                self.locks[root] = self.enter_context(generation_lock(root))

    def store(self):
        """Give PID 1 the shared open descriptions for the whole service."""
        address = os.environ.get("NOTIFY_SOCKET")
        if not address or not self.locks:
            raise ValueError(f"Missing systemd generation store. {STORE_REPAIR}")
        with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as notify:
            notify.settimeout(10)
            notify.connect("\0" + address[1:] if address.startswith("@") else address)
            # An automatic restart can preserve the previous invocation's
            # store. Replace only our entries, while already pinned locally.
            notify.sendall(b"FDSTOREREMOVE=1\nFDNAME=generation")
            socket.send_fds(notify, [b"FDSTORE=1\nFDNAME=generation\nFDPOLL=0"], list(self.locks.values()))
            # Keep the sender alive until the manager attributes the message.
            # ExecStart independently checks what PID 1 actually retained.
            reader, writer = socket.socketpair()
            with reader:
                with writer:
                    socket.send_fds(notify, [b"BARRIER=1"], [writer.fileno()])
                reader.settimeout(10)
                if reader.recv(1):
                    raise ValueError("Unexpected systemd barrier response")

    def consume(self):
        """Strip only our trailing store descriptors, retaining activation."""
        names = os.environ.get("LISTEN_FDNAMES", "").split(":")
        count = len(self.locks)
        if (not count or os.environ.get("LISTEN_PID") != str(os.getpid())
                or os.environ.get("LISTEN_FDS") != str(len(names))
                or "generation" in names[:-count] or names[-count:] != ["generation"] * count):
            raise ValueError(f"Missing systemd generation descriptors. {STORE_REPAIR}")
        remaining = len(names) - count
        returned = range(3 + remaining, 3 + len(names))
        if {identity(os.fstat(fd)) for fd in returned} != {identity(os.fstat(fd)) for fd in self.locks.values()}:
            raise ValueError("Service generation changed since preparation")
        for fd in returned:
            os.close(fd)
        if remaining:
            os.environ.update(LISTEN_FDS=str(remaining), LISTEN_FDNAMES=":".join(names[:remaining]))
        else:
            for key in ("LISTEN_PID", "LISTEN_FDS", "LISTEN_FDNAMES", "LISTEN_PIDFDID"):
                os.environ.pop(key, None)


# Only the isolated holder forks. The ExecStart PID still execs Node in
# place. Both root processes keep the same open lock descriptions, ignore
# group SIGTERM during drain and watch each other as well as the controller.
CONTROLLER_HOLDER = """
import os, select, signal
signal.signal(signal.SIGTERM, signal.SIG_IGN)
parent = os.pidfd_open(os.getpid())
child = os.fork()
if child:
    os.close(parent)
    peer = os.pidfd_open(child)
else:
    peer = parent
poll = select.poll()
poll.register(0, select.POLLIN)
poll.register(peer, select.POLLIN)
os.write(1, b"1")
os.close(1)
if all(fd != 0 for fd, _ in poll.poll()):
    # Peer died first. Retain the pins until even a stopped controller
    # has actually exited. pidfd_send_signal cannot target a recycled PID.
    poll.unregister(peer)
    try:
        signal.pidfd_send_signal(0, signal.SIGKILL)
    except ProcessLookupError:
        pass
    poll.poll()
"""


def retain_controller(pins):
    # Refuse a holder-only handoff, including before either READY byte.
    pins.consume()
    pidfd = os.pidfd_open(os.getpid())
    try:
        holder = subprocess.Popen(
            ["/usr/bin/python3", "-I", "-B", "-S", "-c", CONTROLLER_HOLDER],
            stdin=pidfd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            pass_fds=tuple(pins.locks.values()), cwd="/", env=clean_environment(),
        )
        with holder.stdout:
            if holder.stdout.read(2) != b"11":
                raise ValueError("Controller generation holder failed to start")
    finally:
        os.close(pidfd)
    pins.close()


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

    keep = set(preserve_fds)
    if activation and activation.stop - 3 > len(os.listdir("/proc/self/fd")):
        raise ValueError("Missing systemd activation descriptors")
    keep.update(activation)
    for fd in keep:
        if fd < 3 or not os.get_inheritable(fd):
            raise ValueError("Expected an inherited service descriptor")
    close_on_exec_except(keep)
    return environment


def close_on_exec_except(keep):
    for fd in set(map(int, os.listdir("/proc/self/fd"))) - set(keep) - {0, 1, 2}:
        try:
            os.set_inheritable(fd, False)
        except OSError as error:
            if error.errno != errno.EBADF:
                raise


def _run_node(node, script, args=(), *, cwd="/", flags=(), links=None, preserve_fds=(),
              expected_sha256=None, trees=(), controller=False, recovery=False, legacy_release=None,
              action=None, policy_path=None, settings=None, pins=None, setup=False, expected_node=None, credentials=None,
              ingress_loan=_NO_INGRESS):
    """Start Node with the checked script and working directory."""
    nested = ingress_loan is not _NO_INGRESS
    if nested and (type(ingress_loan) is not _IngressLoan or pins is None or cwd != "/" or args or flags or
                   preserve_fds or controller or recovery or setup or len(trees) != 2 or
                   script != trees[1].root + "/deploy/scripts/ingress-reload-entry.mjs" or
                   any(value is not None for value in (links, legacy_release, action, policy_path, settings, credentials))):
        raise ValueError("Mixed inherited ingress launch")
    if any(not re.fullmatch(r"--max-old-space-size=[1-9][0-9]*", flag) for flag in flags):
        raise ValueError("Unsupported privileged Node option")
    policy = {"links": release_links() if links is None else links, "selections": {}}
    with open_sealed(cwd, stat.S_ISDIR, **policy) as (directory, directory_fd):
        script = os.path.join(directory, script)
        with (
            open_sealed(node, executable=True, **policy) as (executable, node_fd),
            open_sealed(script, **policy) as (entry, entry_fd),
            ExitStack() as stack,
        ):
            check_node_digest(node_fd, expected_sha256)
            if expected_node and ":".join(map(str, identity(os.fstat(node_fd)))) != expected_node:
                raise ValueError("Confirmed Node generation changed before recovery")
            if setup:
                check_setup_node(node_fd, pins)
            os.fchdir(directory_fd)
            environment = controller_environment() if controller else service_environment()
            if legacy_release and args and args[0] == "finish":
                environment["LATEX_RENDERER_RECOVERY_RELEASE"] = legacy_release
            environment.update(settings or {})
            if nested:
                # Never import socket activation, updater admission or other
                # caller descriptors. The waiting owner retains generation pins.
                close_on_exec_except({_INGRESS_SLOT})
            elif not controller:
                environment = prepare_exec(environment, preserve_fds)
            identities = [(directory, directory_fd, stat.S_ISDIR), (executable, node_fd, stat.S_ISREG)]
            # Recovery can ask the application account to reclaim ZIP intake.
            # Keep the pre-deployment release pinned until that work is complete.
            if (action == "helper" or (action == "points" and args[1] == "create")) and os.path.lexists(APP + "/current"):
                release, fd = stack.enter_context(open_sealed(APP + "/current", stat.S_ISDIR, links=release_links(APP)))
                identities.append((release, fd, stat.S_ISDIR))
                environment["LATEX_RENDERER_UPDATER_RELEASE"] = release
            roots = generations([entry, *(path for path, _, _ in identities), *(tree.root for tree in trees)])
            if roots:
                if pins is None:
                    pins = stack.enter_context(GenerationPins())
                pins.pin(*roots)
                if not controller and not nested:
                    locks = list(pins.locks.values())
                    for fd in locks:
                        os.set_inheritable(fd, True)
                    environment["LATEX_RENDERER_GENERATION_FDS"] = ",".join(map(str, locks))
                for path, fd, kind in identities:
                    with open_sealed(path, kind) as (_, checked):
                        if identity(os.fstat(fd)) != identity(os.fstat(checked)):
                            raise ValueError("Selected host path changed during validation")
            guarded_node = (executable, node_fd, entry) if recovery else None
            with snapshot_option(trees, action=action, policy_path=policy_path,
                                 ingress=ingress_loan.operation if nested else _NO_INGRESS, ingress_loan=ingress_loan,
                                 guarded_node=guarded_node, environment=environment,
                                 legacy_release=legacy_release) as preload:
                for tree in trees:
                    tree.revalidate()
                with open_sealed(entry) as (_, checked):
                    version = file_version(os.fstat(checked))
                    if (file_version(os.fstat(entry_fd)) != version
                            or any(tree.versions[entry] != version for tree in trees if entry in tree.versions)):
                        raise ValueError("Privileged script changed during validation")
                argv = ([executable, *preload, "--eval=process.exitCode=1"] if nested else
                        [executable, *flags, *preload, entry, *args])
                if trees:
                    strings = argv + [f"{key}={value}" for key, value in environment.items()]
                    if sum(len(os.fsencode(value)) + 9 for value in strings) > os.sysconf("SC_ARG_MAX") - 16384:
                        raise ValueError("Recovery manifest exceeds the host launch size limit")
                if action == "prepare":
                    pins.store()
                if controller:
                    retain_controller(pins)
                    environment = prepare_exec(environment, preserve_fds)
                    drop_controller_credentials()
                if credentials:
                    uid, gid, groups = credentials
                    os.setgroups(groups)
                    os.setgid(gid)
                    os.setuid(uid)
                os.execve(node_fd, argv, environment)


def _run_nested_ingress(pins, operation, release, *, boot=None, update=None):
    """Internal only. The admitting owner waits inside its lock and generation scopes."""
    admission = getattr(pins, "admission", ())
    if (type(pins) is not GenerationPins or type(admission) is not tuple or len(admission) not in (1, 2) or
            release_links(APP)[APP + "/current"](release) != release):
        raise ValueError("Expected a trusted ingress owner and direct release")
    mutation = admission[0]
    loan = _ingress_identity(mutation, operation, os.getpid())
    pins.pin(release)
    expected_node = None
    health = ()
    if update is not None:
        if (type(update) is not _IngressUpdate or operation is not IngressOperation.APPLY or
                boot is not None or len(admission) != 2 or
                update.application.root != release):
            raise ValueError("Invalid ingress update selection")
        node, digest, expected_node, application = update.node, update.digest, update.expected_node, update.application
    elif boot is None:
        node, digest = active_node(pins)
        application = check_code_tree(release, release=True)
    else:
        if (type(boot) is not _IngressBoot or operation is not boot.operation or
                len(admission) != 1 or boot.application.root != release):
            raise ValueError("Invalid ingress boot selection")
        node, digest, expected_node, application = boot.node, boot.digest, boot.expected_node, boot.application
    trees = (update.host if update is not None else check_code_tree(SERVER), application)
    if update is not None:
        _require_update_selection(update)
    if boot is not None:
        if boot.stamps:
            binding = _boot_binding(boot, trees, mutation)
            health = boot.stamps + ((binding,),)
            loan = loan._replace(health=health)
        elif operation is not IngressOperation.STOPPED:
            raise ValueError("Missing confirmed post-start selection")
        _require_health_selection(boot)
    if pins.admission is not admission or loan != _ingress_identity(mutation, operation, os.getpid(), health):
        raise ValueError("Ingress owner changed during validation")

    # Only the disposable child remaps descriptors. Defer owner termination
    # through child cleanup, including cancellation of the process group.
    previous = signal.pthread_sigmask(signal.SIG_BLOCK, {signal.SIGINT, signal.SIGTERM, signal.SIGHUP})
    try:
        child = os.fork()
        if child == 0:
            try:
                signal.pthread_sigmask(signal.SIG_SETMASK, previous)
                if mutation != _INGRESS_SLOT:
                    os.dup2(mutation, _INGRESS_SLOT)
                os.set_inheritable(_INGRESS_SLOT, True)
                with open(os.devnull, "r+b", buffering=0) as sink:
                    for target in (0, 1, 2):
                        os.dup2(sink.fileno(), target)
                _run_node(node, release + "/deploy/scripts/ingress-reload-entry.mjs",
                          pins=pins, trees=trees, expected_node=expected_node, expected_sha256=digest, ingress_loan=loan)
            finally:
                os._exit(1)
        _, status = os.waitpid(child, 0)
        if pins.admission is not admission or loan != _ingress_identity(mutation, operation, os.getpid(), health):
            raise ValueError("Nested ingress operation failed")
        if operation is IngressOperation.ONLINE and boot and os.waitstatus_to_exitcode(status) == os.EX_CONFIG:
            raise _ExpiredIngress("Expired or changed ingress handoff")
        if status != 0:
            raise ValueError("Nested ingress operation failed")
    finally:
        signal.pthread_sigmask(signal.SIG_SETMASK, previous)


def drop_controller_credentials():
    if os.geteuid() != 0:
        raise ValueError("Expected the privileged controller guard")
    # systemd ! leaves credentials to this guard. Only the guard
    # opens root-private locks. Node always starts unprivileged.
    uid = pwd.getpwnam("latex-renderer-update").pw_uid
    gid = grp.getgrnam("latex-renderer").gr_gid
    if not uid or not gid:
        raise ValueError("Expected an unprivileged controller")
    os.setgroups([])
    os.setgid(gid)
    os.setuid(uid)


def check_node_digest(fd, expected):
    if expected is not None and sha256(fd) != expected:
        raise ValueError("Node.js does not match the expected executable digest")


def registered_tools(pins, record, local_bin, *, candidate=False):
    try:
        return read_registered_tools(pins, record, local_bin)
    except FileNotFoundError as error:
        if candidate:
            raise ValueError("Missing Node.js executable or Corepack package") from error
        raise FileNotFoundError(f"Missing independent Node.js/Corepack registration or package at {record}. "
                                "Register verified packages before setup or boot") from error
    except (OSError, ValueError) as error:
        if candidate:
            raise
        raise ValueError(f"Invalid independent Node.js/Corepack registration at {record}. "
                         f"Recheck against verified packages. {error}") from error


def read_registered_tools(pins, record, local_bin):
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
    pins.pin(node["path"], package["path"])
    selected = select_corepack(package["path"], package["version"],
                               compatibility=local_bin + "/corepack", expected_files=package["files"])
    alias = local_bin + "/node"
    links = {} if alias == node["path"] else {alias: exact_link(alias, node["path"])}
    with open_sealed(alias, links=links, executable=True) as (resolved, fd):
        if resolved != node["path"]:
            raise ValueError("Expected the registered Node.js target")
        check_node_digest(fd, node["sha256"])
        if check_setup_node(fd, pins) != node["version"]:
            raise ValueError("Node.js version differs from the registered version " + node["version"])
    return alias, selected, links, node["sha256"]


def check_registered_corepack(record, *, local_bin=LOCAL_BIN):
    with GenerationPins() as pins:
        alias, selected, links, digest = registered_tools(pins, record, local_bin)
        _run_node(alias, selected.entry, ("--version",), links=links, pins=pins,
                  expected_sha256=digest, trees=(selected.tree,))


def independent_runtime():
    root = APP + "/host-runtime"
    return not os.path.lexists(root) or (
        not os.path.lexists(root + "/active") and not os.path.lexists(root + "/confirmed")
        and os.path.realpath(LOCAL_BIN + "/node") != root + "/bin/node")


def build_tools(pins):
    record = LIBEXEC + "/latex-renderer-runtime.json"
    if independent_runtime():
        return registered_tools(pins, record, LOCAL_BIN)
    selections = {}
    node, root, version = managed_runtime(app=APP, selections=selections)
    pins.pin(node)
    if version is None:
        version = initial_corepack_version(os.path.dirname(root))
    active = APP + "/host-runtime/active" if selections else None
    selected = select_corepack(root, version, compatibility=LOCAL_BIN + "/corepack", active=active)
    alias = LOCAL_BIN + "/node"
    links = {alias: exact_link(alias, node, via=active and active + "/bin/node")}
    return alias, selected, links, None


def check_managed_corepack(pins):
    alias, selected, links, digest = build_tools(pins)
    _run_node(alias, selected.entry, ("--version",), links=links, expected_sha256=digest, trees=(selected.tree,), pins=pins)


@contextmanager
def deployment_tools(pins, source=None):
    pins.pin(source)
    # The driver and the deployment account's unit pin the same selections.
    alias, selected, links, digest = build_tools(pins)
    with open_sealed(alias, links=links, executable=True) as (node, fd):
        with open_sealed(node, executable=True) as (_, checked):
            if file_version(os.fstat(checked)) != file_version(os.fstat(fd)):
                raise ValueError("Deployment Node.js selection changed")
        check_node_digest(fd, digest)
        selected.tree.revalidate()
        if any(re.search(r"[\r\n:]", path) for path in (node, selected.entry)):
            raise ValueError("Expected canonical deployment tool paths")
        yield node, selected.entry, fd


def deployment_tree(pins, root):
    components(root)
    pins.pin(root)
    if root.startswith(APP + "/updater/slots/"):
        # The verified helper supplied its slot as the publication tools.
        # Recheck the exact payload, including shell files, on every handoff.
        tree = selected_slot(pins)
        if root != tree.root:
            raise ValueError("Deployment tools differ from the active Updater")
        with open_sealed(root + "/envelope.json") as (_, fd):
            raw = os.read(fd, 4 * 1024 * 1024)
        if hashlib.sha256(raw).hexdigest() != os.path.basename(root):
            raise ValueError("Deployment envelope changed")
        files = json.loads(raw)["files"]
        expected = {root + "/" + name: record["sha256"] for name, record in files.items()}
        if tree.digests != expected | {root + "/envelope.json": os.path.basename(root)}:
            raise ValueError("Deployment slot payload mismatch")
        return tree
    if not re.fullmatch(re.escape(APP) + r"/(?:releases/[A-Za-z0-9][A-Za-z0-9._-]*|"
                        r"update-staging/(?:privileged(?:-rollback)?|bootstrap|(?:n624-)?initial)-[A-Za-z0-9]{6}/"
                        r"(?:assembly|latex-renderer-server-[0-9][0-9a-z.-]*))", root):
        raise ValueError("Expected a sealed deployment source")
    return check_code_tree(root, release=True)


SHELL_NODE = "/proc/self/fd/3"


def exec_shell(pins, node_fd, directory, argv, env, inherited=()):
    """Keep the checked inode and shared locks in the shell and root children."""
    # 3 = executable, 4..7 = runtime, tools and release pins. 8 and 9
    # remain reserved for direct mutation. Copy above all destinations
    # first, since guard descriptors can themselves be in this range.
    if len(pins.locks) > 4:
        raise ValueError("Too many shell generations")
    env["LATEX_RENDERER_DEPLOY_NODE"] = SHELL_NODE
    os.chdir(directory)
    close_on_exec_except(inherited)
    copies = [fcntl.fcntl(fd, fcntl.F_DUPFD_CLOEXEC, 10) for fd in (node_fd, *pins.locks.values())]
    for target, copy in enumerate(copies, 3):
        os.dup2(copy, target)
    os.execve("/bin/sh", ["/bin/sh", *argv], env)


def bootstrap_download(url, target, limit):
    try:
        subprocess.run([
            "/usr/bin/curl", "-q", "--proto", "=https", "--proto-redir", "=https",
            "--fail", "--silent", "--location", "--max-filesize", str(limit),
            "--output", target, "--", url,
        ], env=clean_environment(), cwd="/", stdin=subprocess.DEVNULL, timeout=180, check=True)
    except subprocess.SubprocessError:
        raise ValueError(f"Could not download {url}") from None


def bootstrap_directory(path, mode):
    parent, name = os.path.split(path)
    with open_sealed(parent, stat.S_ISDIR) as (_, fd):
        if not has_entry(fd, name):
            os.mkdir(name, mode, dir_fd=fd)
            os.chmod(name, mode, dir_fd=fd)
    with open_sealed(path, stat.S_ISDIR):
        pass


@contextmanager
def bootstrap_input(path):
    """Read an external input as data only. Its contents need independent verification."""
    *parents, name = components(path)
    with ExitStack() as stack:
        parent = os.open("/", DIRECTORY_FLAGS)
        stack.callback(os.close, parent)
        for part in parents:
            parent = os.open(part, DIRECTORY_FLAGS, dir_fd=parent)
            stack.callback(os.close, parent)
        with os.fdopen(os.open(name, FILE_FLAGS, dir_fd=parent), "rb") as source:
            if not stat.S_ISREG(os.fstat(source.fileno()).st_mode):
                raise ValueError("Expected a regular bootstrap input")
            yield source


def bootstrap_archive(root, stage, version):
    """Use the verified download beside the extraction, never its mutable imports."""
    tag = "v" + version
    # Match serverArchive in release-build-policy.mjs before Node is installed.
    core = tuple(map(int, version.split("-rc.")[0].split(".")))
    suffix = "-managed.tar.gz" if core > (1, 7, 8) else ".tar.gz"
    name = os.path.basename(root) + suffix
    # The operator verified the attestation before sudo. Obtain the digest
    # independently of the writable release.json in the same directory.
    metadata = stage + "/release.json"
    bootstrap_download("https://api.github.com/repos/n624-dev/latex-renderer/releases/tags/" + tag,
                       metadata, 8 * 1024**2)
    with open(metadata, "rb") as source:
        release = json.load(source)
    assets = [a for a in release.get("assets", []) if isinstance(a, dict)
              and re.fullmatch(r"latex-renderer-server-.*\.tar\.gz", str(a.get("name", "")))]
    if (release.get("immutable") is not True or release.get("draft") is not False
            or release.get("prerelease") is not ("-rc." in version)
            or release.get("tag_name") != tag or len(assets) != 1 or assets[0]["name"] != name
            or type(assets[0].get("size")) is not int or not 0 < assets[0]["size"] <= 1024**3
            or not re.fullmatch("sha256:[a-f0-9]{64}", assets[0].get("digest", ""))):
        raise ValueError("Expected an immutable server release")
    asset = assets[0]
    archive = stage + "/" + name
    with bootstrap_input(root + suffix) as source, open(archive, "xb") as output:
        if os.fstat(source.fileno()).st_size != asset["size"]:
            raise ValueError("Release checksum mismatch")
        remaining = asset["size"]
        while remaining:
            chunk = source.read(min(remaining, 1024**2))
            if not chunk:
                raise ValueError("Incomplete server release")
            output.write(chunk)
            remaining -= len(chunk)
    with open(archive, "rb") as source:
        if "sha256:" + sha256(source.fileno()) != asset["digest"]:
            raise ValueError("Release checksum mismatch")
    return archive


def unpack_bootstrap(archive, prefix, target, *, member=None):
    # Never restore archive owners, permissions or links. Node archives
    # contain unrelated npm links, so select only the pinned executable.
    total = 0
    seen = set()
    with tarfile.open(archive) as bundle:
        for entry in bundle:
            if member and entry.name != prefix + "/" + member:
                continue
            parts = entry.name.split("/")
            if (parts[0] != prefix or any(p in ("", ".", "..") for p in parts)
                    or len(os.fsencode(entry.name)) > 512 or entry.name in seen
                    or not (entry.isdir() or entry.isreg()) or len(seen) >= 50_000):
                raise ValueError("Unexpected bootstrap archive member")
            seen.add(entry.name)
            total += entry.size
            if not 0 <= entry.size <= 256 * 1024**2 or total > 2 * 1024**3:
                raise ValueError("Oversized bootstrap archive")
            path = os.path.join(target, *parts[1:])
            os.makedirs(path if entry.isdir() else os.path.dirname(path), mode=0o755, exist_ok=True)
            if entry.isreg():
                with bundle.extractfile(entry) as source, open(path, "xb") as output:
                    shutil.copyfileobj(source, output)
                    os.fchmod(output.fileno(), 0o755 if entry.mode & 0o111 else 0o644)


def runtime_policy(path):
    with open_sealed(path) as (_, fd):
        with os.fdopen(fd, "rb", closefd=False) as metadata:
            return json.load(metadata)


def verified_runtime(stage, policy, *, download=True):
    cpu = {"x86_64": ("amd64", "x64"), "aarch64": ("arm64", "arm64")}.get(os.uname().machine)
    version, package = policy["version"], policy["corepack"]
    if not cpu or not re.fullmatch(NODE_VERSION, version) or not re.fullmatch(VERSION, package["version"]):
        raise ValueError("Unsupported bootstrap runtime")
    name = "node-v" + version + "-linux-" + cpu[1]
    node, corepack = stage + "/node.tar.xz", stage + "/corepack.tgz"
    if download:
        bootstrap_download(f"https://nodejs.org/dist/v{version}/{name}.tar.xz", node, 80 * 1024**2)
        bootstrap_download("https://registry.npmjs.org/corepack/-/corepack-" + package["version"] + ".tgz",
                           corepack, 8 * 1024**2)
    digest = policy["sha256"][cpu[0]]
    with open(node, "rb") as binary, open(corepack, "rb") as archive:
        if (sha256(binary.fileno()) != digest or
                base64.b64encode(hashlib.file_digest(archive, "sha512").digest()).decode() != package["sha512"]):
            raise ValueError("Bootstrap runtime archive checksum mismatch")
    tools = stage + "/runtime"
    unpack_bootstrap(node, name, tools, member="bin/node")
    unpack_bootstrap(corepack, "package", tools + "/corepack")
    selected = select_corepack(tools + "/corepack", package["version"])
    entry = selected.entry[len(tools + "/corepack/"):]
    with open_sealed(tools + "/bin/node", executable=True) as (_, fd):
        binary_hash = sha256(fd)
    # Only the installation paths come from the host.
    return entry, {
        "node": {"version": version, "source": "sha256-" + digest, "sha256": binary_hash},
        "corepack": {"version": package["version"], "source": "sha512-" + package["sha512"],
                     "files": {p[len(selected.tree.root) + 1:]: h for p, h in selected.tree.digests.items()}},
    }


def register_runtime(record, entry, registration):
    installed = os.path.realpath(LOCAL_BIN + "/corepack")
    if not installed.endswith("/" + entry):
        raise ValueError("Corepack launcher must point directly to " + entry)
    registration["node"]["path"] = os.path.realpath(LOCAL_BIN + "/node")
    registration["corepack"]["path"] = installed.removesuffix("/" + entry)
    bootstrap_directory(LIBEXEC, 0o755)
    with TemporaryDirectory(dir=LIBEXEC) as private:
        candidate = private + "/registration"
        with open(candidate, "x") as output:
            json.dump(registration, output)
            output.flush()
            os.fchmod(output.fileno(), 0o644)
            os.fsync(output.fileno())
        with GenerationPins() as pins:
            registered_tools(pins, candidate, LOCAL_BIN, candidate=True)
        os.link(candidate, record)
        with open_sealed(LIBEXEC, stat.S_ISDIR) as (_, fd):
            os.fsync(fd)


def bootstrap_runtime(stage, source):
    record = LIBEXEC + "/latex-renderer-runtime.json"
    runtime = APP + "/host-runtime"
    if os.path.lexists(record) or os.path.lexists(runtime):
        return  # The normal guard must validate even a partial installation.
    policy = runtime_policy(source + "/deploy/apt/node-runtime.json")
    entry, registration = verified_runtime(stage, policy)
    tools = stage + "/runtime"
    bootstrap_directory(LOCAL_BIN, 0o755)
    alias, shim = LOCAL_BIN + "/node", LOCAL_BIN + "/corepack"
    if not os.path.lexists(alias) and not os.path.lexists(shim):
        # Same initial managed layout as package setup.
        with open(tools + "/node-runtime.json", "x") as output:
            json.dump(policy, output)
        os.rename(tools, runtime)
        os.symlink(runtime + "/bin/node", alias)
        os.symlink(runtime + "/corepack/" + entry, shim)
    else:
        register_runtime(record, entry, registration)


def bootstrap_install(root, env):
    components(root)
    top = os.path.basename(root)
    match = re.fullmatch(r"latex-renderer-server-(" + VERSION + r"(?:-rc\.[1-9][0-9]*)?)", top)
    if not match:
        raise ValueError("Expected a verified external installation bundle")
    if any(os.path.lexists(path) for path in (
            APP + "/current", APP + "/updater", APP + "/releases",
            "/etc/latex-renderer", "/var/lib/latex-renderer")):
        raise ValueError("Use the authenticated updater for an existing host")
    # The stage is private, but the installed runtime must be traversable.
    os.umask(0o022)
    bootstrap_directory(APP, 0o755)
    staging = APP + "/update-staging"
    bootstrap_directory(staging, 0o711)
    stage = subprocess.check_output(["/usr/bin/mktemp", "-d", staging + "/initial-XXXXXX"],
                                    cwd="/", env=clean_environment(), text=True).strip()
    try:
        source = stage + "/" + top
        unpack_bootstrap(bootstrap_archive(root, stage, match[1]), top, source)
        with open_sealed(source + "/.latex-renderer-release.json") as (_, fd):
            with os.fdopen(fd, "rb", closefd=False) as metadata:
                manifest = json.load(metadata)
        if (manifest.get("version") != match[1] or manifest.get("tag") != "v" + match[1]
                or manifest.get("repository") != "n624-dev/latex-renderer" or manifest.get("schemaVersion") != 1
                or not re.fullmatch("[a-f0-9]{40}", manifest.get("commit", ""))):
            raise ValueError("Unexpected bootstrap release identity")
        guard = source + "/deploy/scripts/privileged-runtime.py"
        with open_sealed(guard) as (_, fd), bootstrap_input(__file__) as caller:
            if sha256(fd) != hashlib.sha256(caller.read(os.fstat(fd).st_size + 1)).hexdigest():
                raise ValueError("Installation guard differs from the verified release")
        bootstrap_runtime(stage, source)
        # Keep the private stage until the guarded driver and its children exit.
        result = subprocess.run(["/usr/bin/python3", "-I", "-B", "-S", guard,
                                 "deployment-driver", "install-host", source], cwd=source, env=env)
        sys.exit(result.returncode if result.returncode >= 0 else 128 - result.returncode)
    except tarfile.TarError as error:
        raise ValueError("Invalid bootstrap archive") from error
    finally:
        shutil.rmtree(stage)


def deployment_driver(pins, driver, root, args):
    if driver not in ("install-host", "prepare-host", "deploy-production-release"):
        raise ValueError("Unsupported deployment driver")
    if driver == "install-host":
        if args:
            raise ValueError("Unexpected installation arguments")
    elif (not args or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", args[0])
          or (args[1:] and (driver != "deploy-production-release" or args[1:] != ["--direct-mutation-lock-held"]))):
        raise ValueError("Invalid deployment arguments")
    roots = {root}
    allowed = ["SUDO_USER", "UPDATE_DEPLOY_USER", "HOME", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY",
               "http_proxy", "https_proxy", "no_proxy"]
    if driver != "install-host":
        allowed += ["LATEX_RENDERER_PARENT_MUTATION_LOCK", "LATEX_RENDERER_APPLICATION_ROLLBACK",
                    "UPDATE_MANAGER_SOCKET", "UPDATE_MANAGER_STATE_ROOT"]
        if driver == "prepare-host":
            allowed += ["LATEX_RENDERER_PREPARE_SOURCE", "LATEX_RENDERER_DIRECT_MUTATION_LOCK"]
            roots.add(os.environ.get("LATEX_RENDERER_PREPARE_SOURCE", root))
        else:
            allowed += ["LATEX_RENDERER_DEPLOY_TOOLS_ROOT", "LATEX_RENDERER_BUILD_ROOT",
                        "LATEX_RENDERER_DEPLOYMENT_ENV_FILE", "GATEWAY_WORKER_CONFIG_FILE"]
            roots.add(os.environ.get("LATEX_RENDERER_DEPLOY_TOOLS_ROOT", root))
    env = service_environment() | {name: os.environ[name] for name in allowed if name in os.environ}
    if driver == "install-host" and not root.startswith(APP + "/"):
        return bootstrap_install(root, env)
    direct = args[1:] == ["--direct-mutation-lock-held"] or env.get("LATEX_RENDERER_DIRECT_MUTATION_LOCK") == "true"
    inherited = tuple(fd for fd in (8, 9) if os.path.exists(f"/proc/self/fd/{fd}") and os.get_inheritable(fd)) if direct else ()
    if driver == "install-host":
        inherited = admit_host_install(pins)
    else:
        # Generation pins can create files. The driver still has to prove
        # the inherited locks and repeat admission before preparing the host.
        require_updater_journals_idle()
    pins.pin(*roots)
    with deployment_tools(pins) as (node, _, node_fd):
        trees = {path: deployment_tree(pins, path) for path in roots}
        script = root + "/deploy/scripts/" + driver + ".sh"
        with open_sealed(script) as (_, fd), os.fdopen(fd, "rb", closefd=False) as source:
            data = source.read()
        if hashlib.sha256(data).hexdigest() != trees[root].digests.get(script):
            raise ValueError("Deployment driver changed")
        _, marker, body = data.partition(b"\n# Guarded driver body\n")
        if not marker:
            raise ValueError("Expected a guarded deployment driver")
        for tree in trees.values():
            tree.revalidate()
        env["LATEX_RENDERER_USER_NODE"] = node
        exec_shell(pins, node_fd, root, ["-eu", "-c", body.decode(), script, *args], env, inherited)


BUILD_UNIT = re.compile(r"lr-build-[a-f0-9]{22}")
BUILD_UNSET = (
    "--property=UnsetEnvironment=LD_PRELOAD LD_LIBRARY_PATH LD_AUDIT LD_DEBUG LD_DEBUG_OUTPUT "
    "LD_BIND_NOW LD_BIND_NOT LD_DYNAMIC_WEAK LD_HWCAP_MASK LD_ORIGIN_PATH LD_PROFILE LD_SHOW_AUXV "
    "LD_TRACE_LOADED_OBJECTS LD_USE_LOAD_BIAS GLIBC_TUNABLES GCONV_PATH MALLOC_CHECK_ MALLOC_PERTURB_ "
    "MALLOC_TRACE MALLOC_ARENA_MAX MALLOC_ARENA_TEST MALLOC_MMAP_MAX_ MALLOC_MMAP_THRESHOLD_ "
    "MALLOC_TOP_PAD_ MALLOC_TRIM_THRESHOLD_ BASH_ENV ENV PYTHONHOME PYTHONPATH PYTHONSTARTUP "
    "PYTHONUSERBASE PYTHONINSPECT PYTHONWARNINGS PYTHONBREAKPOINT PYTHONPLATLIBDIR PYTHONPYCACHEPREFIX "
    "NODE_OPTIONS NODE_PATH"
)


def build_state(unit):
    result = subprocess.run([
        "/usr/bin/systemctl", "list-units", "--all", "--no-legend", "--no-pager", "--plain", unit + ".service",
    ], cwd="/", env=clean_environment(), capture_output=True, text=True, timeout=10, check=True)
    if not result.stdout.strip():
        return "collected"
    fields = result.stdout.split()
    if len(fields) < 3 or fields[0] != unit + ".service":
        raise ValueError("Unexpected build unit status")
    return fields[2]


def retain_build(pins, unit, roots):
    """Run in a separate root unit. Never give the DynamicUser the locks."""
    if not BUILD_UNIT.fullmatch(unit) or not roots or roots != generations(roots):
        raise ValueError("Invalid build generation request")
    pins.pin(*roots)
    # Start first. After= prevents entry until READY and orders normal
    # shutdown so that systemd drains the entire worker cgroup first.
    address = os.environ["NOTIFY_SOCKET"]
    with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as notify:
        notify.sendto(b"READY=1", "\0" + address[1:] if address.startswith("@") else address)
    # Bound orphan retention if the launcher dies before submitting the
    # worker, or a short build finishes between polls.
    deadline = time.monotonic() + 30
    started = False
    while True:
        try:
            if build_state(unit) in ("inactive", "failed", "collected"):
                if started or time.monotonic() >= deadline:
                    return
            else:
                started = True
        except (OSError, ValueError, subprocess.SubprocessError):
            # A lost manager connection is not proof of termination.
            pass
        time.sleep(2 if started else 0.1)


# Only the fixed isolated interpreter sees the manager's returned copies.
# Drop them before entering runuser or executing the DynamicUser worker.
BUILD_ENTRY = """
import os, sys
count = int(sys.argv[1])
deployment = sys.argv[2] == '/usr/sbin/runuser'
if ((os.getuid() == 0) != deployment or os.environ.get('LISTEN_PID') != str(os.getpid())
        or os.environ.get('LISTEN_FDS') != str(count)
        or os.environ.get('LISTEN_FDNAMES', '').split(':') != ['generation'] * count):
    sys.exit('Missing build generation descriptors')
for fd in range(3, 3 + count):
    os.close(fd)
for name in ('LISTEN_PID', 'LISTEN_FDS', 'LISTEN_FDNAMES', 'LISTEN_PIDFDID', 'NOTIFY_SOCKET'):
    os.environ.pop(name, None)
if deployment:
    # Receive the already filtered deployment environment through --pipe.
    # Service properties and command lines must not expose credentials.
    import json
    os.execve('/usr/sbin/runuser', sys.argv[2:], json.load(sys.stdin))
os.execv(sys.argv[2], sys.argv[2:])
"""


def pinned_unit(pins, command, worker_args):
    roots = sorted(pins.locks)
    # ExecStartPre is parsed as a systemd command line. Permit only
    # canonical generation names, without quoting or specifier expansion.
    if any(not re.fullmatch(re.escape(APP) + r"/(?:host-runtime(?:/" + GENERATION.pattern +
                            r")?|releases/[a-zA-Z0-9][a-zA-Z0-9._-]*|updater/slots/[0-9a-f]{64})", root)
           for root in roots):
        raise ValueError("Unexpected build generation")
    pre = " ".join(["+/usr/bin/python3", "-I", "-B", "-S", LIBEXEC + "/privileged-runtime.py",
                    "build-store", *roots])
    return [*command, "--property=ExecStartPre=" + pre, "--property=NotifyAccess=exec",
            "--property=FileDescriptorStoreMax=" + str(len(roots)),
            "--property=InaccessiblePaths=-/run/systemd/notify",
            "/usr/bin/python3", "-I", "-B", "-S", "-c", BUILD_ENTRY, str(len(roots)), *worker_args]


def run_build(pins, unit, command, worker_args):
    if pins.locks:
        name = "lr-pins-" + unit.removeprefix("lr-build-") + ".service"
        holder = subprocess.run([
            "/usr/bin/systemd-run", "--quiet", "--collect", "--service-type=notify",
            "--unit=" + name, "--property=TimeoutStartSec=30s",
            BUILD_UNSET, "/usr/bin/python3", "-I", "-B", "-S", LIBEXEC + "/privileged-runtime.py",
            "build-pins", unit, *sorted(pins.locks),
        ], cwd="/", env=clean_environment())
        if holder.returncode:
            return holder.returncode
        # Bind failure still stops the worker. Its own unit's store covers
        # the interval from ExecStartPre through the last cgroup exit.
        command = [*command, "--property=BindsTo=" + name, "--property=After=" + name,
                   "--property=KillSignal=SIGKILL"]
        argv = pinned_unit(pins, command, worker_args)
    else:
        argv = [*command, *worker_args]
    return subprocess.run(argv, cwd="/", env=clean_environment()).returncode


def isolated_build(pins, unit, directory, version, digest, credentials):
    if (not BUILD_UNIT.fullmatch(unit)
            or not re.fullmatch(re.escape(APP) + r"/update-staging/(?:n624-initial|initial|bootstrap|privileged)-[A-Za-z0-9]{6}/build-input", directory)
            or not re.fullmatch(VERSION + r"(?:-rc\.[1-9][0-9]*)?", version)
            or not re.fullmatch("[a-f0-9]{64}", digest)):
        raise ValueError("Invalid isolated build request")
    allowed = {f"--property=LoadCredential={name}:{directory}/{name}"
               for name in ("build-proxy.json", "build-extra-ca.pem")}
    if not set(credentials) <= allowed or len(set(credentials)) != len(credentials):
        raise ValueError("Unexpected isolated build credential")
    tree = check_code_tree(directory)
    worker = directory + "/release-build-worker.mjs"
    archive = directory + "/source.tar.gz"
    if worker not in tree.digests or tree.digests.get(archive) != digest:
        raise ValueError("Invalid isolated build inputs")
    with deployment_tools(pins) as (node, corepack, _):
        tree.revalidate()
        status = run_build(pins, unit, [
            "/usr/bin/systemd-run", "--quiet", "--wait", "--pipe", "--collect", "--service-type=exec",
            BUILD_UNSET, "--unit=" + unit, "--property=DynamicUser=yes", "--property=StateDirectory=" + unit,
            "--property=StateDirectoryMode=0700", "--property=ExecPaths=/var/lib/private/" + unit,
            "--property=ProtectSystem=strict", "--property=ProtectHome=yes", "--property=PrivateTmp=yes",
            "--property=PrivateDevices=yes", "--property=NoNewPrivileges=yes",
            "--property=KillMode=control-group", "--property=RuntimeMaxSec=90min",
            "--setenv=LATEX_RENDERER_COREPACK=" + corepack, *credentials,
        ], [node, worker, archive, version, digest])
        if status:
            raise SystemExit(status)


def run_deployment_unit(pins, command, env, stdout):
    """Stop the separate command cgroup before the driver can roll back."""
    unit = "lr-deploy-" + os.urandom(16).hex() + ".service"
    invocation = pinned_unit(pins, [
        "/usr/bin/systemd-run", "--quiet", "--wait", "--pipe", "--collect", "--same-dir",
        "--unit=" + unit, "--service-type=exec", BUILD_UNSET,
        "--property=KillMode=control-group", "--property=TimeoutStopSec=15s",
    ], command)
    signals = (signal.SIGINT, signal.SIGTERM, signal.SIGHUP)

    def interrupt(signum, _frame):
        raise SystemExit(128 + signum)

    with ExitStack() as handlers:
        for sig in signals:
            previous = signal.signal(sig, interrupt)
            handlers.callback(signal.signal, sig, previous)
        try:
            result = subprocess.run(invocation, env=clean_environment(), input=json.dumps(env),
                                    close_fds=True, text=True, stdout=stdout)
            if result.returncode:
                raise SystemExit(result.returncode)
            return result.stdout
        except BaseException:
            # subprocess.run has reaped systemd-run. Losing that client
            # does not cancel the unit. Keep waiting even on a second ^C.
            for sig in signals:
                signal.signal(sig, signal.SIG_IGN)
            stopped = subprocess.run(
                ["/usr/bin/systemctl", "--quiet", "stop", unit], cwd="/", env=clean_environment(),
                stderr=subprocess.PIPE, text=True,
            )
            # --collect can already have unloaded a failed command.
            if stopped.returncode not in (0, 5):
                print(stopped.stderr, end="", file=sys.stderr)
                print(f"Could not stop {unit}. Check its state before retrying.", file=sys.stderr)
            raise


def run_deployment(user, build, source, args):
    components(build)
    components(source)
    if not re.fullmatch("[a-z_][a-z0-9_-]{0,31}", user) or user == "latex-renderer-update":
        raise ValueError("Expected the deployment user")
    try:
        account = pwd.getpwnam(user)
    except KeyError as error:
        raise ValueError("Missing deployment account") from error
    if not account.pw_uid or os.stat(build, follow_symlinks=False).st_uid != account.pw_uid:
        raise ValueError("Expected a build directory owned by the deployment account")
    components(account.pw_dir)
    tooling = build + "/.deployment-tooling"
    binary = tooling + "/bin"
    home = tooling + "/corepack"
    prepare = args == ["prepare"]
    if not prepare and not (
            args in (["install", "--frozen-lockfile"], ["build:production-services"], ["build:client"], ["verify:mcpb"])
            or (args[:2] == ["exec", "node"] and args[2:] in (
                [build + "/apps/public-web/build.mjs"],
                *([source + "/deploy/scripts/" + name + ".mjs", *flags]
                  for name in ("sync-public-worker-routes", "sync-cloudflare-tunnel-config")
                  for flags in ([], ["--apply"]))))
            or (len(args) == 7 and args[:6] == ["--filter", "@latex-renderer/gateway-worker", "exec",
                                                "wrangler", "deploy", "--config"] and args[6].startswith("/"))
            or (len(args) == 9 and args[:8] == ["--filter", "@latex-renderer/public-web", "exec", "wrangler",
                                               "deploy", "--config", source + "/apps/public-web/wrangler.jsonc",
                                               "--assets"] and args[8].startswith("/"))):
        raise ValueError("Unsupported deployment command")
    with GenerationPins() as pins, deployment_tools(pins, source) as (node, corepack, _):
        command = ["/usr/sbin/runuser", "-u", user, "--", "/usr/bin/env",
                   "HOME=" + account.pw_dir, "USER=" + user, "LOGNAME=" + user,
                   "PNPM_HOME=" + binary, "COREPACK_HOME=" + home, "LATEX_RENDERER_BUILD_ROOT=" + build,
                   "PATH=" + os.path.dirname(node) + ":" + binary + ":/usr/bin:/bin"]
        env = {key: value for key, value in os.environ.items()
               if not re.match(r"^(?:NODE_|LD_|PYTHON|BASH_ENV$|ENV$|LATEX_RENDERER_GENERATION_FDS|LISTEN_)", key)}
        env.update(service_environment())

        def run(*argv, capture=False):
            invocation = [*command, *argv]
            stdout = subprocess.PIPE if capture else None
            if pins.locks:
                return run_deployment_unit(pins, invocation, env, stdout)
            result = subprocess.run(invocation, env=env, close_fds=True, text=True, stdout=stdout)
            if result.returncode:
                raise SystemExit(result.returncode)
            return result.stdout

        if prepare:
            manager = run(node, "-p", "require(process.argv[1]).packageManager", build + "/package.json",
                          capture=True).strip()
            if not re.fullmatch(r"pnpm@\d+\.\d+\.\d+", manager):
                raise ValueError("Expected the release pnpm version")
            run("/usr/bin/mkdir", "-p", binary, home)
            run(node, corepack, "enable", "--install-directory", binary, "pnpm")
            for attempt in range(1, 4):
                try:
                    run(node, corepack, "prepare", manager, "--activate")
                    break
                except SystemExit as error:
                    # Corepack does not retry its download. A signal ends the deployment.
                    if attempt == 3 or not isinstance(error.code, int) or error.code >= 128:
                        raise
                print(f"Preparing pnpm failed; trying again (attempt {attempt + 1}/3).", flush=True)
                time.sleep(attempt * 5)
        else:
            run("/bin/sh", source + "/deploy/scripts/deployment-pnpm.sh", build, binary + "/pnpm", *args)


def check_code_tree(directory, hashes=None, *, release=False, checked=None):
    expected = dict(hashes or {})
    versions, digests = {}, {}
    with open_sealed(directory, stat.S_ISDIR) as (_, fd):
        for path, child, info in walk_code(fd, directory, release):
            versions[path] = file_version(info)
            name = path[len(directory) + 1:]
            if hashes is None:
                if stat.S_ISREG(info.st_mode):
                    digests[path] = checked.digest(path, child, info) if checked else sha256(child)
            elif name in expected or name == "mutation-lock.mjs":
                if not stat.S_ISREG(info.st_mode):
                    raise ValueError("Expected a regular bootstrap module")
                digests[path] = sha256(child)
                if name in expected and expected.pop(name) != digests[path]:
                    raise ValueError("Expected the installed bootstrap-v1 modules")
    if expected:
        raise ValueError("Missing installed bootstrap-v1 modules")
    return CheckedTree(directory, versions, digests, release)


class CheckedFiles:
    """Reuse digests of files that have not changed since an earlier unit start.

    Callers still walk and validate the complete tree. Only the contents of a
    file with the same path and metadata are not read again. The record is lost
    at reboot. Without a usable record every file is read.
    """

    FORMAT = 1
    LIMIT = 8 * 1024 * 1024
    # A later write within one timestamp tick would leave the metadata unchanged.
    SETTLED_NS = 10 * 1_000_000_000

    def __init__(self):
        self.guard, self.stored = None, {}
        try:
            with open_sealed(LIBEXEC + "/privileged-runtime.py") as (_, fd):
                self.guard = sha256(fd)
            self.stored = self.load()
        except (OSError, ValueError, RecursionError):
            pass
        self.hashed, self.current = {}, {}

    @contextmanager
    def directory(self):
        with open_sealed(CHECKED_FILES, stat.S_ISDIR) as (_, fd):
            if stat.S_IMODE(os.fstat(fd).st_mode) != 0o700:
                raise ValueError("Expected a private record directory")
            yield fd

    def load(self):
        with self.directory(), open_sealed(CHECKED_FILES + "/files.json") as (_, fd):
            info = os.fstat(fd)
            if stat.S_IMODE(info.st_mode) != 0o600 or info.st_nlink != 1 or info.st_size > self.LIMIT:
                raise ValueError("Expected a private file record")
            with os.fdopen(fd, "rb", closefd=False) as source:
                data = source.read(self.LIMIT + 1)
        if len(data) > self.LIMIT:
            raise ValueError("Expected a bounded file record")
        match json.loads(data):
            case {"format": self.FORMAT, "guard": self.guard, "files": dict(files)} if all(
                    isinstance(entry, list) and len(entry) == 2 and isinstance(entry[1], str)
                    and re.fullmatch("[a-f0-9]{64}", entry[1]) for entry in files.values()):
                return files
        raise ValueError("Unsupported file record")

    @staticmethod
    def version(info):
        return [info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns,
                info.st_mode, info.st_uid, info.st_gid, info.st_nlink]

    def digest(self, path, fd, info):
        version = self.version(info)
        entry = self.stored.get(path)
        if entry and entry[0] == version:
            self.current[path] = entry
            return entry[1]
        # One start walks deploy/scripts twice, alone and in the release.
        entry = self.hashed.get(path)
        if entry and entry[0] == version:
            return entry[1]
        settled = max(info.st_mtime_ns, info.st_ctime_ns) < time.time_ns() - self.SETTLED_NS
        entry = [version, sha256(fd)]
        if self.version(os.fstat(fd)) == version:
            self.hashed[path] = entry
            if settled:
                self.current[path] = entry
        return entry[1]

    def save(self):
        """Keep the current digests for the next start, if this unit can write them."""
        if self.guard is None or self.current == self.stored:
            return
        data = json.dumps({"format": self.FORMAT, "guard": self.guard, "files": self.current},
                          separators=(",", ":")).encode()
        if len(data) > self.LIMIT:
            return
        name = f"files.{os.getpid()}"
        try:
            with self.directory() as directory:
                fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC,
                             0o600, dir_fd=directory)
                try:
                    with os.fdopen(fd, "wb") as target:
                        target.write(data)
                    os.rename(name, "files.json", src_dir_fd=directory, dst_dir_fd=directory)
                except OSError:
                    os.unlink(name, dir_fd=directory)
                    raise
        except (OSError, ValueError):
            pass


def host_modules(*names):
    versions, digests = {}, {}
    for name in names:
        path = LIBEXEC + "/latex-renderer-updater-" + name + ".mjs"
        with open_sealed(path) as (_, fd):
            versions[path] = file_version(os.fstat(fd))
            digests[path] = sha256(fd)
    return CheckedTree(None, versions, digests)


def predecessor_digest(release, digests):
    digest = hashlib.sha256()
    for path in sorted(digests):
        if "\n" in path:
            raise ValueError("Invalid predecessor manifest entry")
        digest.update(f"{digests[path]}  {path[len(release) + 1:]}\n".encode())
    return digest.hexdigest()


def predecessor_modules(release, tree):
    return {path: digest for path, digest in tree.digests.items()
            if path.startswith((release + "/deploy/lan-https/", release + "/packages/server-setup-core/src/"))
            and path.endswith(".mjs")}


def predecessor_metadata(release, tree):
    """Return checked metadata only for published predecessor layouts."""
    scripts = release + "/deploy/scripts/"
    boot = scripts + "host-mutation-boot.mjs"
    if boot in tree.digests:
        with open_sealed(boot) as (_, fd):
            with os.fdopen(fd, "rb", closefd=False) as source:
                data = source.read()
        if hashlib.sha256(data).hexdigest() != tree.digests[boot]:
            raise ValueError("Selected recovery module changed during validation")
        if re.search(rb"^export const recoveryProtocol = 2;$", data, re.MULTILINE):
            for name in ("mutation-lock", "configure-authentication", "server-setup-initial-host",
                         "server-setup-recovery", "image-manager-recovery", "host-runtime-generation",
                         "refresh-host-runtime"):
                if scripts + name + ".mjs" not in tree.digests:
                    raise ValueError(f"Missing required recovery module: {name}")
            return None, None
        if b"recoveryProtocol" in data:
            raise ValueError("Invalid selected recovery protocol")

    if scripts + "image-manager-recovery.mjs" in tree.digests or scripts + "privileged-runtime.py" in tree.digests:
        raise ValueError("Missing required recovery protocol")
    path = release + "/.latex-renderer-release.json"
    with open_sealed(path) as (_, fd):
        stamp = file_version(os.fstat(fd))
        with os.fdopen(fd, "rb", closefd=False) as source:
            data = source.read()
    metadata = json.loads(data.decode("utf-8"))
    version = metadata.get("version") if isinstance(metadata, dict) else None
    if (not isinstance(version, str) or version not in PREDECESSORS
            or predecessor_digest(release, tree.digests) != PREDECESSORS[version][0]):
        raise ValueError("Expected a verified published predecessor implementation")
    checked = CheckedTree(None, {path: stamp}, {path: hashlib.sha256(data).hexdigest()})
    return checked, PREDECESSORS[version][1]


def check_recovery_release(release, *, refresh=False, checked=None):
    scripts = check_code_tree(release + "/deploy/scripts", checked=checked)
    predecessor, expected_modules = predecessor_metadata(release, scripts)
    if refresh:
        return scripts, predecessor

    # Both recovery protocols load application modules outside deploy/scripts.
    # Bind the full release to the scripts and metadata that selected the protocol.
    application = check_code_tree(release, release=True, checked=checked)
    if any(application.versions.get(path) != version for path, version in scripts.versions.items()):
        raise ValueError("Selected recovery scripts changed during validation")
    if predecessor:
        if any(application.versions.get(path) != version for path, version in predecessor.versions.items()):
            raise ValueError("Selected predecessor metadata changed during validation")
        if predecessor_digest(release, predecessor_modules(release, application)) != expected_modules:
            raise ValueError("Expected verified predecessor setup modules")
    return application, predecessor


BOOT_SETTINGS = "/etc/latex-renderer"


def boot_journals():
    """Metadata only. Clean startup can be a dependency of the lock owner."""
    with ExitStack() as stack:
        directory = os.path.dirname(BOOT_SETTINGS)
        _, parent = stack.enter_context(open_sealed(directory, stat.S_ISDIR))
        for name in (os.path.basename(BOOT_SETTINGS), "installation-transaction"):
            if not has_entry(parent, name):
                return False, False, None
            directory = os.path.join(directory, name)
            _, parent = stack.enter_context(open_sealed(directory, stat.S_ISDIR))
        root = os.fstat(parent)
        if root.st_gid != 0 or stat.S_IMODE(root.st_mode) != 0o700:
            raise ValueError("Unsafe boot transaction directory")
        setup = has_entry(parent, "journal.json")
        staged = (has_entry(parent, "journal.json.server-setup-tmp") or
                  has_entry(parent, "ingress-reload.json.server-setup-tmp"))
        try:
            info = os.stat("ingress-reload.json", dir_fd=parent, follow_symlinks=False)
        except FileNotFoundError:
            journal = None
        else:
            if (not stat.S_ISREG(info.st_mode) or info.st_uid or info.st_gid or
                    info.st_nlink != 1 or stat.S_IMODE(info.st_mode) != 0o600):
                raise ValueError("Unsafe ingress boot journal")
            journal = file_version(info)
        with open_sealed(directory, stat.S_ISDIR) as (_, current):
            if file_version(os.fstat(current)) != file_version(root):
                raise ValueError("Boot transaction directory changed")
        return setup, staged, journal


def require_boot_selection(release, journal=None):
    with open_sealed(APP + "/current", stat.S_ISDIR, links=release_links(APP)) as (current, _):
        setup, staged, observed = boot_journals()
        if current != release or setup or staged or (journal is not None and observed != journal):
            raise ValueError("Changed ingress boot selection")
        return observed


class _IngressBoot(NamedTuple):
    node: str
    digest: str | None
    expected_node: str
    application: CheckedTree
    journal: tuple
    operation: IngressOperation
    stamps: tuple


def _boot_binding(boot, trees, mutation):
    # Hash checked evidence in deterministic order. No descriptor number,
    # process ID, caller hint or journal field selects a generation.
    info = os.fstat(mutation)
    filesystem = getattr(os.fstatvfs(mutation), "f_fsid", None)
    if not filesystem or info.st_size or info.st_ctime_ns <= 0 or not boot.digest:
        raise ValueError("Missing boot continuity evidence")
    digest = hashlib.sha256()

    def include(value):
        digest.update(json.dumps(value, separators=(",", ":")).encode("ascii") + b"\n")

    include(("ingress-boot-v1", filesystem, file_version(info), info.st_gid,
             boot.stamps[:-1], boot.node, boot.digest))
    for tree in trees:
        include(tree.root)
        for path in sorted(tree.versions):
            include((path, tree.versions[path], tree.digests.get(path)))
    return digest.hexdigest()


def _health_stamps(node, journal):
    def stamp(version):
        (dev, ino), size, ctime = version
        return f"{dev}:{ino}:{size}:{ctime}"

    selectors = (APP + "/current", APP + "/host-runtime/confirmed", node)
    selection = tuple((path, stamp(file_version(os.lstat(path)))) for path in selectors)
    return selection + ((BOOT_SETTINGS + "/installation-transaction/ingress-reload.json", stamp(journal)),)


def _require_health_selection(boot, *, finished=False):
    require_restore_complete()
    if boot.stamps and (_health_stamps(boot.node, boot.journal) != boot.stamps or
                        managed_runtime(confirmed=True, app=APP)[0] != boot.node):
        raise ValueError("Changed boot runtime selection")
    observed = require_boot_selection(boot.application.root)
    if not finished and observed != boot.journal:
        raise ValueError("Changed boot decision")
    if finished and boot.operation is IngressOperation.ONLINE and observed is not None:
        raise ValueError("Unfinished post-start decision")


class _ExpiredIngress(ValueError):
    """The online store refused the retained continuity proof."""


class _IngressAdmissionBusy(GenerationBusy):
    """No work has started. Only this refusal can be retried."""


class _IngressConflict(ValueError):
    """Conflicting or changing boot evidence cannot authorize completion."""


_BOOT_UNITS = "/etc/systemd/system"


def _check_completion_units(application):
    for suffix in ("service", "timer"):
        name = "latex-renderer-ingress-completion." + suffix
        expected = application.digests.get(application.root + "/deploy/systemd/" + name)
        with open_sealed(_BOOT_UNITS + "/" + name) as (_, fd):
            info = os.fstat(fd)
            if (info.st_gid or info.st_nlink != 1 or stat.S_IMODE(info.st_mode) != 0o644 or
                    not expected or sha256(fd) != expected or file_version(os.fstat(fd)) != file_version(info)):
                raise _IngressConflict("Changed HTTPS completion unit")


def _complete_boot_ingress():
    """Internal only. Resolve both generations afresh without consulting the journal."""
    _, staged, journal = boot_journals()
    if journal is None and not staged:
        return
    with open_sealed(MUTATION_PATH) as (_, mutation):
        try:
            exclude(mutation, MUTATION_PATH)
        except GenerationBusy as error:
            raise _IngressAdmissionBusy() from error
        _ingress_identity(mutation, IngressOperation.ONLINE, os.getpid())
        require_restore_complete()
        if journal is None or boot_journals() != (False, False, journal):
            raise _IngressConflict("Conflicting post-start work")
        with GenerationPins() as pins:
            pins.admission = (mutation,)
            with open_sealed(APP + "/host-runtime", stat.S_ISDIR) as (_, root):
                if not has_entry(root, "confirmed"):
                    raise ValueError("Missing confirmed post-start runtime")
            node = managed_runtime(confirmed=True, app=APP)[0]
            pins.pin(node)
            stamps = _health_stamps(node, journal)
            with open_sealed(node, executable=True) as (_, fd):
                expected = ":".join(map(str, identity(os.fstat(fd))))
                digest = sha256(fd)
            with open_sealed(APP + "/current", stat.S_ISDIR, links=release_links(APP)) as (release, _):
                pins.pin(release)
                application, predecessor = check_recovery_release(release)
                if predecessor:
                    raise ValueError("Incompatible ingress recovery release")
                _check_completion_units(application)
                boot = _IngressBoot(node, digest, expected, application, journal, IngressOperation.ONLINE, stamps)
                _run_nested_ingress(pins, IngressOperation.ONLINE, release, boot=boot)
                _require_health_selection(boot, finished=True)


def _completion_owner():
    # This dispatch belongs only to PID 1's dedicated system service. Never
    # accept an owner, operation, generation or descriptor from the caller.
    if (os.geteuid() != 0 or os.getppid() != 1 or
            sys.orig_argv != ["/usr/bin/python3", "-I", "-B", "-S",
                              LIBEXEC + "/privileged-runtime.py", "ingress-post-start"]):
        return False
    with open("/proc/self/cgroup", "rb") as source:
        return source.read(256) == b"0::/system.slice/latex-renderer-ingress-completion.service\n"


def _scheduled_ingress():
    if not _completion_owner():
        raise ValueError("Expected the installed ingress completion service")
    initial = boot_journals()
    setup, staged, journal = initial
    if journal is None and not staged:
        return
    if setup or staged:
        raise _IngressConflict("Conflicting setup or staged ingress transaction")
    for attempt in range(6):
        if attempt and boot_journals() != initial:
            raise _IngressConflict("Changed ingress transaction during admission")
        try:
            return _complete_boot_ingress()
        except _IngressAdmissionBusy:
            if attempt == 5:
                raise
        # The failed admission has closed every descriptor before this wait.
        time.sleep(1)


def launch_recovery(args, pins):
    refresh = args[0] == "runtime-refresh"
    stopped = args == ["host-boot", "auth"] and bool(pins.admission)
    if stopped:
        setup, staged, journal = boot_journals()
        if setup or staged or journal is None:
            raise ValueError("Conflicting or interrupted boot transactions")
    if refresh:
        try:
            os.stat(APP, follow_symlinks=False)
        except FileNotFoundError:
            return
    selection = boot_node(pins, refresh=refresh)
    if selection is None:
        if stopped:
            raise ValueError("Missing ingress boot runtime")
        return
    node, digest = selection
    policy = APP + "/updater/host-mutation-v1"
    action = None if refresh else args[1]
    if stopped:
        with open_sealed(node, executable=True) as (_, fd):
            expected_node = ":".join(map(str, identity(os.fstat(fd))))
            if digest is None and node.startswith(APP + "/host-runtime/"):
                digest = sha256(fd)
    trees = () if refresh else (check_code_tree(policy),)
    if action == "provision":
        return _run_node(node, "host-mutation-boot.mjs", (action,), cwd=policy, trees=trees, pins=pins,
                         expected_sha256=digest, recovery=True)

    selected = APP + "/current"
    queued = os.environ.get("LATEX_RENDERER_RECOVERY_RELEASE")
    if action == "runtime":
        queued = args[2]
    if action in ("finish", "runtime"):
        if not queued or not re.fullmatch(re.escape(APP) + r"/releases/[A-Za-z0-9][A-Za-z0-9._-]*", queued):
            raise ValueError("Expected the queued release for boot recovery")
        selected = queued
    with open_sealed(selected, stat.S_ISDIR, links=release_links(APP)) as (release, _):
        pins.pin(release)
        application, predecessor = check_recovery_release(release, refresh=refresh)
        if stopped:
            if predecessor:
                raise ValueError("Incompatible ingress recovery release")
            # A legacy direct launcher can still recover stopped files, but
            # cannot attest a confirmed runtime for a later online operation.
            stamps = ()
            if node.startswith(APP + "/host-runtime/"):
                with open_sealed(APP + "/host-runtime", stat.S_ISDIR) as (_, root):
                    if has_entry(root, "confirmed"):
                        stamps = _health_stamps(node, journal)
            boot = _IngressBoot(node, digest, expected_node, application, journal, IngressOperation.STOPPED, stamps)
            _run_nested_ingress(pins, IngressOperation.STOPPED, release, boot=boot)
            _require_health_selection(boot, finished=True)
            return
        legacy_release = release if predecessor else None
        if predecessor:
            trees += (predecessor,)
        if refresh:
            old = release + "/deploy/scripts/updater-slot-entry.mjs" not in application.digests
            if old:
                trees += (host_modules("slot-entry"),)
            return _run_node(node, "deploy/scripts/refresh-host-runtime.mjs", args[1:], cwd=release, pins=pins,
                             trees=(*trees, application), expected_sha256=digest, recovery=True, legacy_release=legacy_release,
                             action="legacy-refresh" if old else None, policy_path=slot_policy())
        trees += (application,)
        # Compact activation's transport check imports the installed slots module.
        if release + "/deploy/scripts/updater-socket-v1.mjs" in application.digests:
            trees += (check_code_tree(APP + "/updater/bootstrap-v1", BOOTSTRAP_V1),)
        if action == "runtime":
            _, _, _, expected_node, expected_manifest, mode, operation, *image = args
            if (mode not in ("compact", "classic") or
                    not (operation == "restore" and not image or operation in ("confirm", "replace")
                         and len(image) == 1 and re.fullmatch(r"sha256:[0-9a-f]{64}", image[0]))):
                raise ValueError("Invalid runtime recovery arguments")
            snapshot = json.dumps(module_manifest(trees), separators=(",", ":")).encode()
            if expected_manifest and hashlib.sha256(snapshot).hexdigest() != expected_manifest:
                raise ValueError("Recovery manifest changed before startup")
            return _run_node(node, release + "/deploy/scripts/setup-runtime-recovery.mjs",
                             (mode, operation, *image), pins=pins, trees=trees, expected_node=expected_node,
                             expected_sha256=digest, recovery=True, legacy_release=legacy_release)
        _, staged, journal = boot_journals()
        if staged or journal is not None:
            raise ValueError("Ingress recovery required before ordinary boot recovery")
        _run_node(node, "host-mutation-boot.mjs", (action, release), cwd=policy, pins=pins,
                  trees=trees, expected_sha256=digest, recovery=True, legacy_release=legacy_release)


def slot_policy():
    return LIBEXEC + "/latex-renderer-updater-slot-entry.mjs"


def active_node(pins, *, confirmed=False):
    if not independent_runtime():
        node = managed_runtime(app=APP, confirmed=confirmed)[0]
        pins.pin(node)
        return node, None
    alias, _, links, digest = registered_tools(pins, LIBEXEC + "/latex-renderer-runtime.json", LOCAL_BIN)
    with open_sealed(alias, links=links, executable=True) as (node, fd):
        check_node_digest(fd, digest)
        return node, digest


def selected_slot(pins):
    with open_sealed(APP + "/updater/state.json") as (_, fd):
        with os.fdopen(fd, encoding="utf-8", closefd=False) as source:
            slot = json.load(source).get("current")
    return _checked_slot(pins, slot)


def _checked_slot(pins, slot):
    if not isinstance(slot, str) or not re.fullmatch("[0-9a-f]{64}", slot):
        raise ValueError("Expected an installed Updater slot")
    root = APP + "/updater/slots/" + slot
    pins.pin(root)
    tree = check_code_tree(root)
    if tree.digests.get(root + "/envelope.json") != slot:
        raise ValueError("Expected the selected Updater envelope")
    return tree


MUTATION_PATH = "/run/latex-renderer-mutation/mutation.lock"
RESTORE_STATE = "/var/lib/latex-renderer-restore"


class _HostLockBusy(GenerationBusy):
    """An exclusive flock failed before dispatch."""


def exclude(fd, path):
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        raise _HostLockBusy("Host operation in progress.") from None
    info = os.fstat(fd)
    if info.st_nlink != 1 or not os.path.samestat(info, os.lstat(path)):
        raise ValueError("Host lock identity changed")
    return info


def lock_helper(stack, path, gid):
    with open_sealed(os.path.dirname(path), stat.S_ISDIR) as (_, parent):
        fd = os.open(os.path.basename(path), FILE_FLAGS | os.O_CREAT, 0o600, dir_fd=parent)
    stack.callback(os.close, fd)
    info = os.fstat(fd)
    mode = stat.S_IMODE(info.st_mode)
    if (not stat.S_ISREG(info.st_mode) or info.st_uid or info.st_nlink != 1 or
            mode not in (0o600, 0o640, 0o644, 0o660) or (mode == 0o660 and info.st_gid != gid)):
        raise ValueError("Expected the root-owned Updater helper lock")
    exclude(fd, path)
    os.fchmod(fd, 0o600)
    os.fsync(fd)
    return fd


def updater_state():
    with open_sealed(APP + "/updater/state.json") as (_, fd):
        with os.fdopen(fd, "rb", closefd=False) as source:
            return json.load(source)


def bootstrap_owns_mutation(mutation):
    # A direct upgrade uses a short-lived flock subprocess. The PID in
    # /proc/locks may already be gone. Check the live description instead.
    info = os.fstat(mutation)
    entry = os.fsencode(APP + "/updater/bootstrap-v1/updater-bootstrap.mjs")
    for pid in os.listdir("/proc"):
        if not pid.isdecimal():
            continue
        proc = "/proc/" + pid
        try:
            if os.stat(proc).st_uid:
                continue
            with open(proc + "/cmdline", "rb") as source:
                args = source.read().split(b"\0")
            if entry not in args:
                continue
            command = args[args.index(entry) + 1:-1]
            if command != [b"activate"] and not (len(command) == 2 and command[0] == b"upgrade"):
                continue
            for fd in os.listdir(proc + "/fd"):
                path = proc + "/fd/" + fd
                if not os.path.samestat(info, os.stat(path)):
                    continue
                with open(proc + "/fdinfo/" + fd, encoding="ascii") as status:
                    if any(line.split()[2:5] == ["FLOCK", "ADVISORY", "WRITE"]
                           for line in status if line.startswith("lock:")) and os.path.samestat(info, os.stat(path)):
                        return True
        except (FileNotFoundError, ProcessLookupError):
            continue
    return False


def activation_preparation(mutation):
    # Only the pending controller's fixed preparation request belongs to
    # the active bootstrap job. Other helpers must take their own lock.
    if not updater_state()["pending"] or not bootstrap_owns_mutation(mutation):
        return False
    request = b'{"verb":"prepare-host-mutation"}\n'
    os.set_blocking(0, False)
    poll = select.poll()
    poll.register(0, select.POLLIN)
    deadline = time.monotonic() + 5
    received = b""
    while received != request:
        remaining = deadline - time.monotonic()
        if remaining <= 0 or not poll.poll(int(remaining * 1000)):
            return False
        try:
            chunk = os.read(0, len(request) + 1 - len(received))
        except BlockingIOError:
            continue
        received += chunk
        if not chunk or not request.startswith(received):
            return False
    reader, writer = os.pipe()
    try:
        os.write(writer, request)
        os.dup2(reader, 0)
    finally:
        os.close(reader)
        os.close(writer)
    return True


def require_restore_complete():
    for journal in ("pending.json", "resume.json"):
        try:
            os.lstat(os.path.join(RESTORE_STATE, journal))
        except FileNotFoundError:
            continue
        raise GenerationBusy("Finish backup restore with sudo n624-latex server restore recover")


def require_updater_journals_idle(operation="replacing Updater tools"):
    setup, staged, ingress = boot_journals()
    if setup or staged or ingress is not None:
        # This is a durable conflict, not contention for bootstrap-resume to retry.
        raise ValueError("Review pending setup or ingress recovery before " + operation)


def admit_host_install(stack):
    # install-host copies the guard directly. Only the first installation
    # can precede provisioning of the mutation lock.
    try:
        os.lstat(MUTATION_PATH)
    except FileNotFoundError:
        with open_sealed(APP, stat.S_ISDIR) as (_, app):
            if has_entry(app, "updater"):
                with open_sealed(APP + "/updater", stat.S_ISDIR) as (_, updater):
                    if has_entry(updater, "host-mutation-v1"):
                        raise ValueError("Missing installed host mutation lock")
        require_updater_journals_idle()
        return ()
    _, mutation = stack.enter_context(open_sealed(MUTATION_PATH))
    info = exclude(mutation, MUTATION_PATH)
    if stat.S_IMODE(info.st_mode) != 0o440:
        raise ValueError("Expected the protected host mutation lock")
    require_updater_journals_idle()
    # Keep the same description above the guarded shell's reserved slots.
    held = fcntl.fcntl(mutation, fcntl.F_DUPFD, 10)
    stack.callback(os.close, held)
    return (held,)


def admission_locks(stack, args):
    if args == ["host-boot", "auth"]:
        _, staged, journal = boot_journals()
        if not staged and journal is None:
            return ()
        _, mutation = stack.enter_context(open_sealed(MUTATION_PATH))
        exclude(mutation, MUTATION_PATH)
        require_restore_complete()
        return (mutation,)
    # These dispatches do not take the updater lock below. Leave server
    # restore and the existing terminal wizard available for recovery.
    if (args[:1] in (["backup"], ["update-preflight"]) or args[:2] == ["setup", "agent"]
            or args[:2] == ["legacy-unit", "run-update-refresh"]):
        require_restore_complete()

    # All installed mutators take mutation, then helper (if used), then pins.
    # Clean boot recovery and controller readiness do not require admission.
    bootstrap = args in (["bootstrap-boot"], ["bootstrap-resume"]) or args[:1] == ["updater-bootstrap"]
    helper = bootstrap or args[:1] in (["updater-helper"], ["recovery-point"])
    activating = args in (["updater-activation-step"], ["updater-activate"])
    if args[:1] == ["updater-bootstrap"]:
        if os.geteuid() != 0:
            raise SystemExit(77)
        if args != ["updater-bootstrap", "recover"]:
            if (len(args) != 3 or args[1] != "upgrade"
                    or not re.fullmatch(r"v?" + VERSION + r"(?:-rc\.[1-9][0-9]*)?", args[2])
                    or any(len(n) > 16 or int(n) > 2**53 - 1 for n in re.findall("[0-9]+", args[2]))):
                raise SystemExit(64)
    if args == ["updater-recover"]:
        if updater_state()["pending"] is None:
            return ()
    elif not helper and not activating and args != ["updater-resume"]:
        return ()
    _, mutation = stack.enter_context(open_sealed(MUTATION_PATH))
    try:
        info = exclude(mutation, MUTATION_PATH)
    except GenerationBusy:
        if args != ["updater-helper"] or not activation_preparation(mutation):
            raise
        mutation = None
    if ((activating or args in (["updater-resume"], ["updater-recover"], ["updater-helper"], ["recovery-point"]))
            and os.path.lexists(APP + "/updater/host-policy-bootstrap.json")):
        raise GenerationBusy("Finish Updater bootstrap first.")
    require_restore_complete()
    collecting = args == ["recovery-point", "gc"]
    if bootstrap or collecting or (args == ["updater-helper"] and mutation is not None):
        # Even opening the helper lock can create or chmod it. Check first.
        if stat.S_IMODE(info.st_mode) != 0o440 or info.st_gid != grp.getgrnam("latex-renderer").gr_gid:
            raise ValueError("Expected the protected host mutation lock")
    if activating:
        # Exit 76 releases mutation after the listener and controller stop.
        # The frozen bootstrap needs a fresh decision before slot selection.
        require_updater_journals_idle("Updater activation")
    elif args == ["updater-resume"] and updater_state()["pending"] is not None:
        raise ValueError("Recover interrupted Updater activation first")
    elif collecting:
        # The selected slot may predate journal-aware collection.
        require_updater_journals_idle("collection")
    elif bootstrap or args == ["updater-recover"] or (args == ["updater-helper"] and updater_state()["pending"] is not None):
        # A pending controller's fixed nested request already proved the
        # outer bootstrap owns mutation.
        require_updater_journals_idle()
    elif args == ["updater-helper"]:
        # Exit 75 is the controller's preparation refusal. A deployment
        # failure here would incorrectly request automatic rollback.
        try:
            require_updater_journals_idle()
        except (OSError, ValueError) as error:
            raise GenerationBusy("Review pending setup or ingress recovery before changing releases") from error
    if not helper:
        return (mutation,)
    serial = lock_helper(stack, APP + "/update-staging/update-helper.lock", grp.getgrnam("latex-renderer").gr_gid)
    return (mutation, serial) if mutation is not None else (serial,)


def activation():
    # Each attempt exits (including its pins) before waiting for admission.
    def run(action, timeout):
        return subprocess.run(["/usr/bin/python3", "-I", "-B", "-S", LIBEXEC + "/privileged-runtime.py", action],
                              env=clean_environment(), cwd="/", timeout=timeout)
    deadline = time.monotonic() + 7200
    delay = 3
    while time.monotonic() < deadline:
        result = run("updater-activation-step", 300)
        if result.returncode == os.EX_TEMPFAIL:
            time.sleep(min(delay, max(0, deadline - time.monotonic())))
            delay = min(delay * 2, 30)
            continue
        if result.returncode == 76:
            try:
                run("updater-activate", 240).check_returncode()
            finally:
                run("updater-recover", 120).check_returncode()
                subprocess.run(["/usr/bin/systemctl", "start", "latex-renderer-update-manager.service"],
                               check=True, env=clean_environment(), timeout=120)
        else:
            result.check_returncode()
        return
    raise GenerationBusy("Timed out waiting for Updater activation")


def check_bootstrap_host(pins):
    policy = APP + "/updater/host-mutation-v1"
    record = preflight_record()
    with open_sealed(APP + "/current", stat.S_ISDIR, links=release_links(APP)) as (root, _):
        pins.pin(root)
        with open_sealed(root + "/.latex-renderer-release.json") as (_, fd):
            with os.fdopen(fd, "rb", closefd=False) as source:
                version = json.load(source).get("version")
    if not isinstance(version, str) or not re.fullmatch(VERSION + r"(?:-rc\.[1-9][0-9]*)?", version):
        raise ValueError("Check the installed application release")
    if ((record is None and version in PREFLIGHT_VERSIONS)
            or (record is not None and record["phase"] != "complete")
            or os.path.lexists(policy + "/intent.json") or os.path.lexists(policy + "/completing")):
        raise ValueError("Complete sudo /usr/bin/n624-latex server update-preflight first")
    if os.path.lexists(APP + "/updater/host-policy-installer.json"):
        raise ValueError("Finish the interrupted host policy installation first")
    for name in ("ready", "host-tools-v1-ready"):
        with open_sealed(policy + "/" + name) as (_, fd):
            if os.read(fd, 3) != b"1\n":
                raise ValueError("Check the installed host policy")
    if not os.path.lexists(APP + "/updater/host-policy-bootstrap.json"):
        with open_sealed(LIBEXEC + "/privileged-runtime.py", executable=True):
            pass


class _IngressUpdate(NamedTuple):
    node: str
    digest: str
    expected_node: str
    application: CheckedTree
    host: CheckedTree
    rollback: CheckedTree
    slot: CheckedTree
    nominated: CheckedTree
    pair: tuple


def _ingress_update_profile():
    if os.geteuid() != 0 or os.getppid() != 1:
        return "unsupported-sandbox"
    if independent_runtime():
        return "runtime-unconfirmed"
    with open_sealed(APP + "/host-runtime", stat.S_ISDIR) as (_, root):
        if not has_entry(root, "confirmed") or managed_runtime(app=APP)[0] != managed_runtime(
                app=APP, confirmed=True)[0]:
            return "runtime-unconfirmed"
    with open("/proc/self/cgroup", "rb") as source:
        if not re.fullmatch(rb"0::/system\.slice/run-[a-z0-9-]+\.service\n", source.read(256)):
            return "unsupported-sandbox"
    # No installed helper + boot + rollback combination has been qualified.
    # Never authorize from an environment flag, a fixture or a CI artifact.
    return "host-unproven"


def _update_pair():
    # Veto only. The checked provider validates canonical records, exact
    # historical templates, settings, TLS and the dedicated live service.
    stamps = []
    with open_sealed(BOOT_SETTINGS, stat.S_ISDIR) as (_, directory):
        if not has_entry(directory, "ingress-nginx.conf"):
            return "no-dedicated-config"
        if not has_entry(directory, "ingress-management.json"):
            return "management-unconfirmed"
    for name, maximum in (("ingress-nginx.conf", 65536), ("ingress-management.json", 4096)):
        with open_sealed(BOOT_SETTINGS + "/" + name) as (_, fd):
            info = os.fstat(fd)
            if info.st_nlink != 1 or not 0 < info.st_size <= maximum:
                return "unsafe-files"
            if name == "ingress-nginx.conf":
                digest = sha256(fd)
            else:
                record = json.loads(os.read(fd, maximum + 1).decode("utf-8"))
                if not isinstance(record, dict):
                    return "unsafe-files"
                if "disabledId" in record:
                    return "disabled"
                if record.get("configSha256") != digest:
                    return "configuration-changed"
            stamps.append(file_version(info))
            if file_version(os.fstat(fd)) != stamps[-1]:
                return "configuration-changed"
    return tuple(stamps)


_UPDATE_GUARDS = ("refresh-host-runtime.mjs", "server-install-files.mjs", "server-install-store.mjs",
                  "release-retention.mjs", "host-mutation-policy.mjs", "inherited-mutation-lock.mjs",
                  "mutation-lock.mjs", "host-runtime-generation.mjs", "host-mutation-boot.mjs",
                  "ingress-reload-entry.mjs", "ingress-reload.mjs", "ingress-reload-store.mjs")


def _checked_update_bytes(tree, name, maximum=4 * 1024 * 1024):
    path = tree.root + "/" + name
    with open_sealed(path) as (_, fd):
        info = os.fstat(fd)
        if (info.st_nlink != 1 or not 0 < info.st_size <= maximum or
                file_version(info) != tree.versions[path]):
            raise ValueError("Invalid update evidence")
        with os.fdopen(fd, "rb", closefd=False) as source:
            data = source.read(info.st_size + 1)
        if (len(data) != info.st_size or file_version(os.fstat(fd)) != tree.versions[path] or
                hashlib.sha256(data).hexdigest() != tree.digests[path]):
            raise ValueError("Changed update evidence")
    return data


def _update_manifest(tree):
    def unique(pairs):
        value = dict(pairs)
        if len(value) != len(pairs):
            raise ValueError("Ambiguous release metadata")
        return value

    def invalid(_):
        raise ValueError("Invalid release metadata")

    raw = _checked_update_bytes(tree, ".latex-renderer-release.json", 128 * 1024)
    manifest = json.loads(raw.decode("utf-8"), object_pairs_hook=unique, parse_constant=invalid)
    version, commit = manifest["version"], manifest["commit"]
    if (not re.fullmatch(VERSION + r"(?:-rc\.[1-9][0-9]*)?", version) or
            not re.fullmatch("[a-f0-9]{40}", commit) or manifest["tag"] != "v" + version or
            os.path.basename(tree.root) != "v" + version + "-" + commit[:12]):
        raise ValueError("Inconsistent release metadata")
    return manifest


def _update_slot_tools(application, rollback, slot):
    # The running controller can still belong to the retained release.
    # Only an exact, unique envelope ID selects its checked originals.
    slot_id = os.path.basename(slot.root)
    if (not re.fullmatch("[a-f0-9]{64}", slot_id) or
            slot.digests[slot.root + "/envelope.json"] != slot_id):
        return False
    sources = [tree for tree in (application, rollback)
               if tree.digests.get(tree.root + "/.latex-renderer-updater.json") == slot_id]
    if len(sources) != 1:
        return False
    source = sources[0]
    slot.revalidate()
    raw = _checked_update_bytes(slot, "envelope.json")
    if raw != _checked_update_bytes(source, ".latex-renderer-updater.json", 128 * 1024):
        return False
    manifest = _update_manifest(source)
    files = json.loads(raw.decode("utf-8"))["files"]
    bundle = "deploy/scripts/host-tools.mjs"
    required = {bundle, "deploy/scripts/update-manager.mjs", "deploy/scripts/update-manager-helper.mjs"}
    if (not isinstance(files, dict) or not required <= files.keys() or
            len(files) > 64 or len(slot.digests) != len(files) + 1):
        return False
    # Recreate the bootstrap-v1 envelope from checked payloads. Compare
    # bytes so duplicate keys and alternate encodings cannot hide a claim.
    payload = {}
    for name in files:
        if name != "package.json" and not re.fullmatch(r"deploy/scripts/[A-Za-z0-9_-]+\.(?:mjs|sh)", name):
            return False
        path = slot.root + "/" + name
        size = slot.versions[path][1]
        if not 0 < size <= 4 * 1024 * 1024:
            return False
        payload[name] = dict(sha256=slot.digests[path], bytes=size)
    envelope = dict(schemaVersion=1, requiredNodeMajor=24, version=manifest["version"],
                    commit=manifest["commit"], files=payload)
    if raw != (json.dumps(envelope, separators=(",", ":")) + "\n").encode():
        return False

    # Only now read the bundle as data. Require the exact packageUpdaterTools
    # encoding in its fixed order, including both delimiters and the final LF.
    packed = _checked_update_bytes(slot, bundle)
    if packed != _checked_update_bytes(source, bundle):
        return False
    prefix, suffix = b"export default ", b";\n"
    embedded = json.loads(packed[len(prefix):-len(suffix)].decode("utf-8"))
    tools = {}
    for name in ("privileged-runtime.py", "install-github-cli.py"):
        path = "deploy/scripts/" + name
        if not isinstance(embedded[name], str):
            return False
        data = embedded[name].encode("utf-8")
        digest = hashlib.sha256(data).hexdigest()
        if (digest != source.digests[source.root + "/" + path] or
                digest != application.digests[application.root + "/" + path] or
                data != _checked_update_bytes(source, path)):
            return False
        tools[name] = embedded[name]
    return packed == prefix + json.dumps(tools, ensure_ascii=False, separators=(",", ":")).encode() + suffix


def _update_guard_refusal(application, rollback, slot, host):
    def matches(tree, names):
        for name in names:
            path = "/deploy/scripts/" + name
            expected = application.digests.get(application.root + path)
            if not expected or tree.digests.get(tree.root + path) != expected:
                return False
        return True

    if not matches(rollback, _UPDATE_GUARDS + ("privileged-runtime.py",)):
        return "rollback-incompatible"
    for name in ("ingress-management", "ingress-nginx", "public-routing-nginx"):
        path = "/packages/server-setup-core/src/" + name + ".mjs"
        expected = application.digests.get(application.root + path)
        if not expected or any(tree.digests.get(tree.root + path) != expected for tree in (host, rollback)):
            return "template-incompatible"
    if not matches(slot, ("update-manager-helper.mjs", "updater-slot-entry.mjs",
                          "server-install-store.mjs", "mutation-lock.mjs", "release-retention.mjs",
                          "prepare-host.sh", "deploy-production-release.sh")):
        return "updater-incompatible"
    try:
        if not _update_slot_tools(application, rollback, slot):
            return "updater-incompatible"
    except (KeyError, OSError, TypeError, ValueError, RecursionError):
        return "updater-incompatible"
    if not matches(host, ("privileged-runtime.py", "ingress-preload.mjs", "ingress-runtime-host.mjs",
                          "ingress-runtime-apply.mjs", "ingress-runtime-online.mjs", "ingress-candidate-probe.mjs",
                          "ingress-reload-store.mjs", "ingress-runtime-commands.mjs", "ingress-runtime.mjs")):
        return "host-incompatible"
    return None


def _retained_update(application, rollback):
    # A failed switch can leave a current link without a verified retention
    # entry. Never select a path from the ledger. Compare both pinned trees.
    with open_sealed(APP + "/update-staging/release-retention.json") as (_, fd):
        info = os.fstat(fd)
        if info.st_nlink != 1 or info.st_size > 65536 or stat.S_IMODE(info.st_mode) != 0o600 or info.st_gid:
            return False
        ledger = json.loads(os.read(fd, 65537).decode("utf-8"))
        if file_version(os.fstat(fd)) != file_version(info):
            return False
    current, previous = os.path.basename(application.root), os.path.basename(rollback.root)
    return (ledger.get("format") == 1 and ledger.get("previous") == previous and ledger.get("deleting", []) == [] and
            [item["id"] for item in ledger["successful"][:2]] == [current, previous])


def _require_update_selection(update):
    require_restore_complete()
    require_updater_journals_idle()
    require_boot_selection(update.application.root)
    state = updater_state()
    if (state["current"] != os.path.basename(update.slot.root) or state["pending"] is not None or
            state["candidate"] != (None if update.nominated is update.slot else os.path.basename(update.nominated.root)) or
            not _retained_update(update.application, update.rollback) or _update_pair() != update.pair or
            managed_runtime(app=APP)[0] != update.node or managed_runtime(app=APP, confirmed=True)[0] != update.node or
            _ingress_update_profile() is not None):
        raise ValueError("Changed ingress update selection")
    _check_completion_units(update.application)
    with open_sealed(LIBEXEC + "/privileged-runtime.py", executable=True) as (_, fd):
        if sha256(fd) != update.host.digests[SERVER + "/deploy/scripts/privileged-runtime.py"]:
            raise ValueError("Incompatible installed guard")
    update.slot.revalidate()
    if update.nominated is not update.slot:
        update.nominated.revalidate()
    update.rollback.revalidate()


def _apply_update_ingress(pins, rollback, version, pair, slot):
    # The controller treats a failed deployment as a possible application
    # rollback. A separate HTTPS failure must never initiate that switch.
    try:
        if len(pins.admission) != 2 or type(pair) is not tuple or len(pair) != 2:
            return "unverified-installation"
        _ingress_identity(pins.admission[0], IngressOperation.APPLY, os.getpid())
        require_restore_complete()
        require_updater_journals_idle()
        with open_sealed(APP + "/current", stat.S_ISDIR, links=release_links(APP)) as (release, _):
            if release == rollback.root or not re.fullmatch("v" + re.escape(version) + "-[0-9a-f]{12}",
                                                            os.path.basename(release)):
                return "release-changed"
            pins.pin(release)
            application, legacy = check_recovery_release(release)
            if legacy:
                return "release-incompatible"
            host = check_code_tree(SERVER)
            refusal = _update_guard_refusal(application, rollback, slot, host)
            if refusal:
                return refusal
            try:
                manifest = _update_manifest(application)
            except (KeyError, OSError, TypeError, ValueError, RecursionError):
                return "release-changed"
            if manifest["version"] != version:
                return "release-changed"
            # Activation cannot begin until this helper releases admission.
            # The running and nominated controllers must both be compatible.
            state = updater_state()
            target = application.digests.get(release + "/.latex-renderer-updater.json")
            if (state["pending"] is not None or state["current"] != os.path.basename(slot.root) or
                    state["candidate"] == state["current"] or
                    target != (state["current"] if state["candidate"] is None else state["candidate"])):
                return "updater-incompatible"
            nominated = slot if state["candidate"] is None else _checked_slot(pins, target)
            if nominated is not slot and _update_guard_refusal(application, rollback, nominated, host):
                return "updater-incompatible"
            if not _retained_update(application, rollback):
                return "retention-unverified"
            if _update_pair() != pair:
                return "configuration-changed"
            refusal = _ingress_update_profile()
            if refusal:
                return refusal
            node = managed_runtime(app=APP, confirmed=True)[0]
            pins.pin(node)
            with open_sealed(node, executable=True) as (_, fd):
                update = _IngressUpdate(node, sha256(fd), ":".join(map(str, identity(os.fstat(fd)))),
                                        application, host, rollback, slot, nominated, pair)
            _run_nested_ingress(pins, IngressOperation.APPLY, release, update=update)
            require_updater_journals_idle()
            require_boot_selection(release)
            return "verified"
    except Exception:
        try:
            require_updater_journals_idle()
        except Exception:
            return "recovery-required"
        return "verification-failed"


def _helper_input():
    # Preserve the helper's existing bounded stdin protocol byte for byte.
    # Never let the request specify an ingress action, path or descriptor.
    try:
        data = sys.stdin.buffer.read(32769)
    except OSError as error:
        raise GenerationBusy("Update helper input unavailable") from error
    if len(data) > 32768:
        raise GenerationBusy("Update helper request is too large")
    return data


def _replay_helper_input(data):
    try:
        sender, reader = socket.socketpair()
        with sender, reader:
            sender.setblocking(False)
            sender.sendall(data)
            os.dup2(reader.fileno(), 0)
    except OSError as error:
        raise GenerationBusy("Update helper input unavailable") from error


def _update_request():
    data = _helper_input()
    _replay_helper_input(data)
    try:
        request = json.loads(data.decode("utf-8"))
    except (ValueError, RecursionError):
        return None
    if (isinstance(request, dict) and request.get("verb") == "apply-locked" and
            request.get("lockProtocol") == 2 and isinstance(request.get("version"), str) and
            re.fullmatch("v?" + VERSION + r"(?:-rc\.[1-9][0-9]*)?", request["version"])):
        return request
    return None


def _wait_for_update(pins):
    # A failed or interrupted deployment belongs to normal helper recovery.
    # Never run HTTPS from the rollback helper or a partially switched tree.
    previous = signal.pthread_sigmask(signal.SIG_BLOCK, {signal.SIGINT, signal.SIGTERM, signal.SIGHUP})
    try:
        try:
            child = os.fork()
        except OSError as error:
            raise GenerationBusy("Application update helper unavailable") from error
        if child == 0:
            try:
                signal.pthread_sigmask(signal.SIG_SETMASK, previous)
                launch_updater(pins, "helper")
            finally:
                # Exec has not happened. Treat preparation failure as a
                # refusal, never as a reason to roll back the application.
                os._exit(os.EX_TEMPFAIL)
        _, status = os.waitpid(child, 0)
        if status:
            code = os.waitstatus_to_exitcode(status)
            raise SystemExit(code if code > 0 else 128 - code)
    finally:
        signal.pthread_sigmask(signal.SIG_SETMASK, previous)


def _report_ingress_update(result):
    try:
        print("ingress-update=" + result, file=sys.stderr)
    except OSError:
        pass  # A lost diagnostic must not cause application rollback.


def _ingress_update_qualification():
    pair = _update_pair()
    return pair, pair if isinstance(pair, str) else _ingress_update_profile()


def _ingress_status_qualification(pins, nonce, admitted_generation):
    """Sample the actual helper's refusal under nonblocking admission."""
    admission = getattr(pins, "admission", ())
    if (type(pins) is not GenerationPins or type(admission) is not tuple or len(admission) not in (1, 2) or
            not isinstance(nonce, str) or not re.fullmatch("[a-f0-9]{32}", nonce)):
        return None
    try:
        checked = time.time_ns() // 1_000_000
        identity = _ingress_lock_identity(admission[0])
        generation = admitted_generation()
        if not isinstance(generation, str) or not re.fullmatch("[a-f0-9]{64}", generation):
            return None
        require_restore_complete()
        require_updater_journals_idle()
        pair, reason = _ingress_update_qualification()
        if reason not in ("management-unconfirmed", "disabled", "configuration-changed",
                          "runtime-unconfirmed", "unsupported-sandbox", "host-unproven"):
            return None
        require_updater_journals_idle()
        require_restore_complete()
        if ((pair, reason) != _ingress_update_qualification() or generation != admitted_generation() or
                pins.admission is not admission or identity != _ingress_lock_identity(admission[0])):
            return None
        return dict(nonce=nonce, generation=generation, checkedAt=checked, reason=reason)
    except (GenerationBusy, OSError, ValueError, RecursionError):
        return None


def _status_stamp(path):
    try:
        return file_version(os.lstat(path))
    except FileNotFoundError:
        return None


def _status_generation():
    # This private identity also catches a switch away and back. Only the
    # canonical ingress review digest crosses the controller socket.
    transaction = BOOT_SETTINGS + "/installation-transaction"
    auth = BOOT_SETTINGS + "/authentication-transaction"
    if any(_status_stamp(path) is not None for path in (
            auth + "/journal.json", auth + "/.journal.tmp", BOOT_SETTINGS + "/.authentication-env.tmp",
            APP + "/updater/host-policy-bootstrap.json")):
        raise GenerationBusy("Pending host change")
    paths = [BOOT_SETTINGS, auth, transaction, transaction + "/journal.json", transaction + "/ingress-reload.json",
             *(BOOT_SETTINGS + "/" + name for name in ("renderer.env", "ingress-nginx.conf",
                                                       "ingress-management.json", "lan-https-client.json")),
             _BOOT_UNITS + "/latex-renderer-ingress.service", MUTATION_PATH, RESTORE_STATE,
             APP, APP + "/current", APP + "/updater/state.json", APP + "/host-runtime",
             APP + "/update-staging/update-helper.lock",
             APP + "/host-runtime/active", APP + "/host-runtime/confirmed", LIBEXEC + "/privileged-runtime.py"]
    return hashlib.sha256(json.dumps([_status_stamp(path) for path in paths]).encode()).hexdigest()


def _status_sample(nonce):
    # Never use lock_helper, generation_lock or activation_preparation here.
    # Release admission before hashing the package or querying systemd.
    gid = grp.getgrnam("latex-renderer").gr_gid
    state = _status_stamp(APP + "/updater/state.json")
    if not state or state[1] > 65536 or updater_state()["pending"] is not None:
        raise GenerationBusy("Pending activation")
    with open_sealed(MUTATION_PATH) as (_, mutation), GenerationPins() as pins:
        info = exclude(mutation, MUTATION_PATH)
        if info.st_gid != gid:
            raise ValueError("Unexpected mutation group")
        _ingress_lock_identity(mutation)
        pins.admission = (mutation,)
        # The first ordinary operation creates this second lock. Never
        # provision it from a read, or enter during an activation handoff.
        path = APP + "/update-staging/update-helper.lock"
        if _status_stamp(path) is not None:
            _, serial = pins.enter_context(open_sealed(path))
            if stat.S_IMODE(exclude(serial, path).st_mode) != 0o600:
                raise ValueError("Unexpected helper lock")
            pins.admission = (mutation, serial)
        require_restore_complete()
        generation = _status_generation()
        if _status_stamp(APP + "/updater/state.json") != state:
            raise GenerationBusy("Pending activation")
        setup, staged, reload = boot_journals()
        if staged or (setup and reload is not None):
            raise ValueError("Uncertain installation")
        if setup or reload is not None:
            recovery = "setup-pending" if setup else "reload-pending"
            reason = None
        else:
            qualification = _ingress_status_qualification(pins, nonce, _status_generation)
            if not qualification or qualification["generation"] != generation:
                raise ValueError("Unverified update qualification")
            reason, recovery = qualification["reason"], "none"
        require_restore_complete()
        if generation != _status_generation():
            raise ValueError("Changed observation")
        return generation, reason, recovery


def _status_worker(tree, node, sample):
    entry = SERVER + "/deploy/scripts/ingress-status-entry.mjs"
    if entry not in tree.digests:
        raise ValueError("Missing packaged observer")
    env = clean_environment()
    with snapshot_option((tree,), environment=env) as preload:
        # No inherited service, mutation or generation descriptors. Bound the
        # output before buffering it and kill only this private query group.
        with subprocess.Popen([f"/proc/self/fd/{node}", *preload, entry], pass_fds=(node,),
                              cwd="/", env=env, start_new_session=True, stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as child:
            try:
                child.stdin.write(json.dumps(sample).encode())
                child.stdin.close()
                result = child.stdout.read(513)
                if not 0 < len(result) <= 512 or child.wait() != 0:
                    raise ValueError("Invalid status")
                return result
            finally:
                if child.poll() is None:
                    os.killpg(child.pid, signal.SIGKILL)


def _observe_ingress_status(nonce):
    checked = time.time_ns() // 1_000_000
    before = _status_sample(nonce)
    _, reason, recovery = before
    tree = check_code_tree(SERVER)
    node = os.path.dirname(SERVER) + "/runtime/bin/node"
    with (open_sealed(LIBEXEC + "/privileged-runtime.py") as (_, guard),
          open_sealed(node, executable=True) as (_, executable),
          open_sealed(APP + "/current", stat.S_ISDIR, links=release_links(APP)) as (root, _),
          open_sealed(root + "/deploy/systemd/latex-renderer-ingress.service") as (path, unit)):
        if sha256(guard) != tree.digests.get(SERVER + "/deploy/scripts/privileged-runtime.py"):
            raise ValueError("Unmatched helper")
        versions = [file_version(os.fstat(fd)) for fd in (executable, unit)]
        if not 0 < versions[1][1] <= 65536:
            raise ValueError("Invalid template")
        template = os.read(unit, 65537).decode("utf-8")
        result = _status_worker(tree, executable, dict(nonce=nonce, reason=reason, recovery=recovery,
                                                      checkedAt=checked, shippedUnit=template))
        tree.revalidate()
        with open_sealed(node, executable=True) as (_, active), open_sealed(path) as (_, shipped):
            if versions != [file_version(os.fstat(fd)) for fd in (active, shipped)]:
                raise ValueError("Changed observer")
    if before != _status_sample(nonce) or not checked <= time.time_ns() // 1_000_000 <= checked + 750:
        raise ValueError("Changed status")
    return result


def _status_request(data):
    try:
        request = json.loads(data)
    except (ValueError, RecursionError):
        request = None
    if not isinstance(request, dict) or request.get("verb") != "ingress-status":
        if b"ingress-status" in data:
            raise SystemExit(64)
        return False
    nonce = request.get("nonce")
    if (not isinstance(nonce, str) or not re.fullmatch("[0-9a-f]{32}", nonce) or
            data != b'{"verb":"ingress-status","nonce":"' + nonce.encode() + b'"}\n'):
        raise SystemExit(64)

    def expired(*_):
        raise TimeoutError()

    previous = signal.signal(signal.SIGALRM, expired)
    try:
        signal.setitimer(signal.ITIMER_REAL, 0.75)
        result = _observe_ingress_status(nonce)
        sys.stdout.buffer.write(result)
    except Exception:
        raise SystemExit(os.EX_TEMPFAIL) from None
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, previous)
    return True


def _update_helper(pins):
    if len(pins.admission) != 2:
        return launch_updater(pins, "helper")
    try:
        require_restore_complete()
        require_updater_journals_idle()
    except (ValueError, OSError) as error:
        raise GenerationBusy("Review pending setup or ingress recovery before changing releases") from error
    try:
        pair, reason = _ingress_update_qualification()
        if reason is None:
            request = _update_request()
            if request is None:
                reason = "not-forward-update"
            else:
                version = request["version"].removeprefix("v")
                with open_sealed(APP + "/current", stat.S_ISDIR, links=release_links(APP)) as (root, _):
                    if request.get("expectedReleaseId") != os.path.basename(root):
                        raise ValueError("Unexpected current release")
                    pins.pin(root)
                    rollback, legacy = check_recovery_release(root)
                    if legacy:
                        reason = "rollback-incompatible"
                    slot = selected_slot(pins)
    except (OSError, ValueError, RecursionError):
        reason = "unverified-installation"
    if reason is not None:
        if reason not in ("no-dedicated-config", "not-forward-update"):
            _report_ingress_update(reason)
        return launch_updater(pins, "helper")
    _wait_for_update(pins)
    result = _apply_update_ingress(pins, rollback, version, pair, slot)
    _report_ingress_update(result)


def launch_updater(pins, action, arguments=()):
    bootstrap = APP + "/updater/bootstrap-v1"
    trees = []
    settings = {}
    flags = ()
    cwd = LIBEXEC
    if action == "bootstrap":
        # Recheck after helper admission and any retained-generation handoff.
        require_updater_journals_idle()
        check_bootstrap_host(pins)
    if action == "helper":
        alias, package, links, digest = build_tools(pins)
        with open_sealed(alias, links=links, executable=True) as (node, _):
            settings["LATEX_RENDERER_COREPACK"] = package.entry
        trees.append(package.tree)
    else:
        if action == "recover" and os.environ.get("LATEX_RENDERER_TOOL_GENERATION") in pins.locks:
            node, digest = boot_node(pins)
        else:
            recovering = action == "recover" or (action == "bootstrap" and arguments[0] != "upgrade")
            node, digest = active_node(pins, confirmed=recovering)
    trees.append(check_code_tree(bootstrap, BOOTSTRAP_V1))
    if action in ("controller", "helper", "points", "prepare", "resume", "check"):
        slot = selected_slot(pins)
        if action in ("controller", "prepare") and (record := preflight_record()):
            if record.get("phase") != "complete" and (
                    record.get("phase") != "notify" or updater_state() != record["slot"]):
                raise GenerationBusy("Check the preflight Updater selection before startup.")
        if action == "helper" and (record := preflight_record()):
            if record.get("phase") != "complete":
                raise GenerationBusy("Update preflight paused. Retry sudo /usr/bin/n624-latex server update-preflight.")
            if slot.root + "/deploy/scripts/updater-slot-entry.mjs" not in slot.digests:
                raise ValueError("Upgrade the independent Updater before applying application updates")
        trees.extend([slot, host_modules("slot-entry", "transport")])
        settings["LATEX_RENDERER_UPDATER_SLOT"] = os.path.basename(slot.root)
        if action in ("controller", "helper", "points"):
            entry, args = slot_policy(), (action, *arguments)
        else:
            if action == "resume":
                trees.append(host_modules("activation"))
                # ExecStopPost runs even on refusal before stop. Veto a new stop,
                # but allow transport recovery for an already stopped controller.
                try:
                    require_updater_journals_idle("stopping the Updater")
                except (OSError, ValueError):
                    settings["LATEX_RENDERER_UPDATER_PRESERVE_RUNNING"] = "1"
            entry, args = "latex-renderer-updater-transport.mjs", (action,)
    elif action == "bootstrap":
        cwd = (APP + "/updater/bootstrap-recovery" if arguments[0] in ("bootstrap-boot", "bootstrap-resume")
               else SERVER + "/deploy/scripts")
        trees.append(check_code_tree(cwd))
        entry, args = "upgrade-updater.mjs", arguments
    elif action == "activation":
        trees.append(host_modules("slot-entry", "activation"))
        entry, args = "latex-renderer-updater-activation.mjs", ()
        flags = ("--max-old-space-size=64",)
    else:
        trees.append(host_modules("slot-entry"))
        cwd, entry, args = bootstrap, "updater-bootstrap.mjs", (action,)
    admission = getattr(pins, "admission", ())
    if admission:
        for fd in admission:
            os.set_inheritable(fd, True)
        settings["LATEX_RENDERER_ADMISSION_FDS"] = ",".join(map(str, admission))
    _run_node(node, entry, args, cwd=cwd, flags=flags, preserve_fds=admission, trees=trees, controller=action == "controller",
              action=action, policy_path=(cwd + "/updater-slot-entry.mjs" if action == "bootstrap" else slot_policy()),
              pins=pins, settings=settings, expected_sha256=digest)


def launch_installer(pins, source, rollback):
    node, digest = active_node(pins)
    settings = {}
    if rollback:
        tree = selected_slot(pins)
        source = tree.root
        settings["LATEX_RENDERER_UPDATER_SLOT"] = os.path.basename(source)
        trees = (check_code_tree(APP + "/updater/bootstrap-v1", BOOTSTRAP_V1), host_modules("slot-entry"), tree)
        entry, args, policy = slot_policy(), ("rollback",), slot_policy()
    else:
        components(source)
        if not re.fullmatch(re.escape(APP) + r"/(?:releases/[A-Za-z0-9][A-Za-z0-9._-]*|update-staging/(?:privileged|bootstrap|initial)-[A-Za-z0-9]{6}/assembly)", source):
            raise ValueError("Expected a sealed installation source")
        pins.pin(source)
        trees = (check_code_tree(source + "/deploy/scripts"),)
        entry, args, policy = "deploy/scripts/install-updater.mjs", (), source + "/deploy/scripts/updater-slot-entry.mjs"
    direct = os.environ.get("LATEX_RENDERER_DIRECT_MUTATION_LOCK") == "true"
    if direct:
        settings["LATEX_RENDERER_DIRECT_MUTATION_LOCK"] = "true"
    _run_node(node, entry, args, cwd=LIBEXEC if rollback else source, pins=pins, expected_sha256=digest,
              trees=trees, action="rollback" if rollback else "install", policy_path=policy,
              preserve_fds=tuple(fd for fd in (8, 9) if os.path.exists(f"/proc/self/fd/{fd}") and os.get_inheritable(fd)) if direct else (),
              settings=settings)


def launch_backup(pins, action, checked=None):
    if action == "--create-only":
        return launch_account_command(pins, "backup")
    with open_sealed(APP + "/current", stat.S_ISDIR, links=release_links(APP)) as (release, _):
        pins.pin(release)
        tools = os.environ.get("LATEX_RENDERER_TOOL_GENERATION")
        node, digest = (tools + "/node", None) if tools and tools in pins.locks else active_node(pins)
        tree = check_code_tree(release, release=True, checked=checked)
        settings = {key: os.environ[key] for key in ("BACKUP_DIRECTORY", "DATABASE_PATH", "CREDENTIALS_DIRECTORY")
                    if key in os.environ}
        entry = "backup.mjs" if action == "--retention-only" else "backup-control.mjs"
        _run_node(node, "deploy/scripts/" + entry, (action,), cwd=release, settings=settings, expected_sha256=digest,
                  pins=pins, trees=(tree, host_modules("slot-entry")), action="backup", policy_path=slot_policy())


def setup_shell(pins, release, script, args):
    with deployment_tools(pins) as (_, _, fd):
        check_setup_node(fd, pins)
        tree = check_code_tree(release, release=True)
        tree.revalidate()
        env = service_environment()
        if script == "restore-managed-runtime.sh":
            args = ["--deployment-node", SHELL_NODE, *args]
            env.update(IMAGE_MANAGER_REPO_ROOT=release, LATEX_RENDERER_RESTORE_LOCK_HELD="1")
        exec_shell(pins, fd, release, [release + "/deploy/scripts/" + script, *args], env)


def check_setup_node(fd, pins):
    try:
        version = subprocess.check_output(
            [f"/proc/self/fd/{fd}", "--version"], pass_fds=(fd, *pins.locks.values()),
            cwd="/", env=clean_environment(), timeout=10,
        ).decode().strip()
    except subprocess.SubprocessError as error:
        raise ValueError("Cannot determine the Node.js version") from error
    if not re.fullmatch("v" + NODE_VERSION, version):
        raise ValueError("The service Node.js is incompatible")
    return version[1:]


def caller_file_options(args):
    """Name files relative to the directory where the command was run.

    Node starts in the release, whose CLI may be older than this guard.
    Keep every path component so that the kernel resolves symbolic links.
    """
    result = []
    value = False
    for index, arg in enumerate(args):
        if arg == "--" and not value:
            return result + args[index:]
        name, separator, path = arg.partition("=")
        option = re.fullmatch(r"--(?:[a-z]+-)*file", name)
        if value and arg and (arg == "-" or not arg.startswith("-")):
            arg = os.path.join(os.getcwd(), arg)
        elif option and path:
            arg = name + separator + os.path.join(os.getcwd(), path)
        value = bool(option and not separator)
        result.append(arg)
    return result


def launch_setup(pins, operation, expected, args):
    with open_sealed(APP + "/current", stat.S_ISDIR, links=release_links(APP)) as (release, _):
        if expected is not None and expected != release:
            raise ValueError("Setup release changed")
        pins.pin(release)
        scripts = "deploy/scripts/"
        settings = {}
        allowed = ["TERM"]
        image = r"sha256:[a-f0-9]{64}"
        match operation, args:
            case "server", [verb, *_] if verb in ("setup", "ai", "chatgpt", "config", "auth", "ticket-keys", "notifications", "restore"):
                entry = scripts + "n624-latex-server.mjs"
                allowed += ["SUDO_USER", "SUDO_UID"]
                if verb in ("setup", "ticket-keys", "notifications", "restore", "ai", "chatgpt", "config", "auth"):
                    allowed.append("N624_SETUP_LOCALE")
                args = caller_file_options(args)
            case "apply-published", []:
                # Keep the package's approval logic for the continuation.
                # Include the newly published release in the same snapshot.
                node, digest = active_node(pins)
                return _run_node(node, scripts + "n624-latex-server.mjs", cwd=SERVER, pins=pins,
                                 trees=(check_code_tree(SERVER), check_code_tree(release, release=True)),
                                 settings={"LATEX_RENDERER_PREPARED_RELEASE": release},
                                 expected_sha256=digest, setup=True)
            case "prepare", []:
                entry = scripts + "server-setup-prepare.mjs"
            case "wizard", [frontend, scope] if (frontend in ("--web", "--cui") and
                                                scope in ("--existing", "--initial", "--ingress")):
                entry = scripts + "server-setup.mjs"
                allowed += ["UPDATE_DEPLOY_USER", "N624_INITIAL_RUNTIME", "SUDO_UID"]
                if frontend == "--cui":
                    allowed.append("N624_SETUP_LOCALE")
            case "existing", [verb] if verb in ("--inspect", "--setup-apply", "--recover"):
                entry = scripts + "server-setup.mjs"
                allowed += ["SUDO_UID"]
                args = ["--existing-operation", verb]
            case "image", [] | [_] if not args or re.fullmatch(image, args[0]):
                entry = scripts + "image-manager.mjs"
                settings["IMAGE_MANAGER_REPO_ROOT"] = release
                if args:
                    settings["LATEX_RENDERER_RESTORE_LOCK_HELD"] = "1"
                allowed += [key for key in os.environ if re.fullmatch(r"(?:https?|ftp|all|no)_proxy", key, re.I)]
                args = ["--prepare-initial-runtime", *args]
            case "runtime", [mode, action, *image]:
                return launch_recovery(["host-boot", "runtime", release, None, None, mode, action, *image], pins)
            case "output", []:
                entry = scripts + "prepare-renderer-output.mjs"
                args = ["--install-tools"]
            case "agent", ["--retire-key"] | ["--connect", _] | ["--connect", _, "--rotate-agent-key"]:
                entry = "apps/public-mcp-agent/dist/setup.js"
                args.insert(1 if len(args) == 1 else 2, "/etc/latex-renderer/chatgpt")
            case "restore", ["--cold"] | ["--cold", "--defer-rebuild"]:
                return setup_shell(pins, release, "restore-managed-runtime.sh", args)
            case "restore", ["--confirm-initial-image", target] | ["--check-initial-image", target] if re.fullmatch(image, target):
                return setup_shell(pins, release, "restore-managed-runtime.sh", args)
            case "install-launcher", []:
                return setup_shell(pins, release, "install-n624-latex.sh", args)
            case "docker", []:
                return setup_shell(pins, release, "configure-rootless-docker.sh", args)
            case _:
                raise ValueError("Unsupported setup operation")
        settings.update({name: os.environ[name] for name in allowed if name in os.environ})
        alias, package, links, digest = build_tools(pins)
        package.tree.revalidate()
        tree = check_code_tree(release, release=True)
        _run_node(alias, entry, args, links=links, cwd=release, expected_sha256=digest,
                  trees=(tree,), settings=settings, pins=pins, setup=True)


def mutation_permissions():
    """Retain the published 0440 ABI with read access for the Updater only."""
    import struct
    path = "/run/latex-renderer-mutation/mutation.lock"
    uid = pwd.getpwnam("latex-renderer-update").pw_uid
    with open_sealed(path) as (_, fd):
        info = os.fstat(fd)
        if (not uid or info.st_nlink != 1 or stat.S_IMODE(info.st_mode) != 0o440 or
                info.st_gid != grp.getgrnam("latex-renderer").gr_gid or
                not os.path.samestat(info, os.lstat("/run/latex-renderer/mutation.lock"))):
            raise ValueError("Expected the prepared host mutation layout")
        # Linux POSIX access ACL v2. Owner and named user read, group and
        # other have no access. The read mask preserves predecessor mode checks.
        entries = [(1, 4, -1), (2, 4, uid), (4, 0, -1), (16, 4, -1), (32, 0, -1)]
        acl = struct.pack("<I", 2) + b"".join(struct.pack("<HHI", tag, bits, user & 0xffffffff)
                                            for tag, bits, user in entries)
        os.setxattr(fd, "system.posix_acl_access", acl)
        if os.getxattr(fd, "system.posix_acl_access") != acl:
            raise ValueError("Expected Updater-only mutation access")


def preflight_record():
    try:
        with open_sealed(APP + "/updater/host-mutation-v1/preflight.json") as (_, fd):
            with os.fdopen(fd, "rb", closefd=False) as source:
                record = json.load(source)
    except FileNotFoundError:
        return None
    if record.get("phase") == "complete" and os.path.exists(APP + "/updater/host-mutation-v1/completing"):
        record["phase"] = "notify"
    if record.get("policyVersion") != 1:
        raise ValueError("A matching host policy version is required")
    return record


def check_tool_generation(root, pins, *, mounted=True, checked=None):
    if not re.fullmatch(re.escape(APP) + "/legacy-tools/[a-f0-9]{64}", root):
        raise ValueError("Expected a verified host tool generation")
    pins.pin(root)
    tree = check_code_tree(root, checked=checked)
    files = {path[len(root)+1:]: value for path, value in tree.digests.items()}
    data = (json.dumps(files, sort_keys=True, separators=(",", ":")) + "\n").encode()
    if hashlib.sha256(data).hexdigest() != os.path.basename(root):
        raise ValueError("Verify the selected tools before starting the service")
    for name in ("node", "gh", "corepack"):
        with open_sealed(root + "/" + name, executable=True):
            pass
    if mounted:
        with open_sealed(LOCAL_BIN, stat.S_ISDIR) as (_, fd):
            if (not os.path.samestat(os.fstat(fd), os.lstat(root)) or
                    not os.fstatvfs(fd).f_flag & os.ST_RDONLY):
                raise ValueError("Expected the private read-only tool directory")
    tree.revalidate()


def launch_account_command(pins, command):
    tools = os.environ.get("LATEX_RENDERER_TOOL_GENERATION")
    if not tools or tools not in pins.locks:
        raise ValueError("Expected the checked service tool generation")
    backup = command == "backup"
    user = pwd.getpwnam("latex-renderer-backup" if backup else "latex-renderer")
    group = grp.getgrnam("latex-renderer").gr_gid
    if not user.pw_uid or not group:
        raise ValueError("Expected an unprivileged service account")
    groups = [grp.getgrnam("latex-renderer-backup").gr_gid] if backup else []
    with open_sealed(APP + "/current", stat.S_ISDIR, links=release_links(APP)) as (release, _):
        pins.pin(release)
        tree = check_code_tree(release, release=True)
        # Keep the original unit's application settings and credentials.
        env = {k: v for k, v in os.environ.items() if k.startswith(("BACKUP_", "UPDATE_MANAGER_"))
               or k in ("DATABASE_PATH", "STORAGE_ROOT", "CREDENTIALS_DIRECTORY",
                        "UPDATE_REFRESH_MAX_WAIT_MS", "UPDATE_REFRESH_POLL_MS")}
        if backup and re.fullmatch(r"[0-9a-f]{32}", os.environ.get("INVOCATION_ID", "")):
            env["INVOCATION_ID"] = os.environ["INVOCATION_ID"]
        _run_node(tools + "/node", "deploy/scripts/" + command + ".mjs",
                  ("--create-only",) if backup else (), cwd=release, trees=(tree,), settings=env,
                  pins=pins, credentials=(user.pw_uid, group, groups))


def legacy_unit(pins, command, checked=None):
    if command == "run-update-refresh":
        return launch_account_command(pins, command)
    tools = os.environ.get("LATEX_RENDERER_TOOL_GENERATION")
    if not tools:
        raise ValueError("Expected the installed legacy unit policy")
    # The other mode needs no work here. Return before reading the release.
    # Any other mode value continues to the selected command, which rejects it.
    mode = os.environ.get("RENDERER_RUNTIME_MODE", "classic")
    if (command in ("wait-rootless-docker", "restore-managed-runtime") and mode == "compact"
            or command == "idle-container-engine" and mode == "classic"):
        return
    with open_sealed(APP + "/current", stat.S_ISDIR, links=release_links(APP)) as (release, _):
        pins.pin(release)
        tree, _ = check_recovery_release(release, checked=checked)
        if checked:
            checked.save()
        node = tools + "/node"
        if command == "prepare-renderer-output":
            return _run_node(node, "deploy/scripts/prepare-renderer-output.mjs", cwd=release, trees=(tree,), pins=pins)
        env = service_environment()
        # renderer.env settings consumed by the image unit and its pre/post
        # scripts, the watchdog, refresh and engine idle commands.
        for key in (
            "RENDERER_RUNTIME_MODE", "HTTP_IDLE_ENABLED", "WORKER_IDLE_ENABLED", "MANAGER_IDLE_TIMEOUT_SECONDS",
            "HTTP_IDLE_TIMEOUT_SECONDS", "WORKER_IDLE_TIMEOUT_SECONDS", "RENDERER_ENV_FILE",
            "RENDERER_ENVIRONMENT_ROOT", "RENDERER_WORKER_USER", "IMAGE_MANAGER_STATE_ROOT", "IMAGE_MANAGER_STATE_FILE",
            "ROOTLESS_DOCKER_WAIT_ATTEMPTS", "ROOTLESS_DOCKER_WAIT_SECONDS", "IMAGE_MANAGER_READY_ATTEMPTS",
            "ALLOW_ROOTFUL_DOCKER", "DATABASE_PATH", "IMAGE_CLEANUP_INTERVAL_HOURS", "IMAGE_CLEANUP_RETENTION_HOURS",
            "IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES", "IMAGE_BUILD_CACHE_MAX_GIB", "IMAGE_MANAGER_FETCH_TIMEOUT_MS", "IMAGE_MANAGER_BASE_EXPORT_TIMEOUT_MS",
            "IMAGE_MANAGER_ADVISORY_MAX_AGE_SECONDS", "IMAGE_MANAGER_MAX_OPERATION_LOG_BYTES", "TEXLIVE_IMAGE_REPOSITORY",
            "TEXLIVE_ARCHIVE_ROOT", "TEXLIVE_SNAPSHOT_LOOKBACK_DAYS", "TEXLIVE_CURL_CONNECT_TIMEOUT_SECONDS",
            "TEXLIVE_CURL_MAX_TIME_SECONDS", "TEXLIVE_PROFILE_CURL_MAX_TIME_SECONDS", "RUNTIME_FORMAT_JOBS",
            "NOTIFY_SOCKET", "CREDENTIALS_DIRECTORY", "IMAGE_MANAGER_TOKEN_FILE", "IMAGE_MANAGER_PORT",
            "IMAGE_MANAGER_HOST", "IMAGE_MANAGER_URL", "TMPDIR", "HOME", "DOCKER_CONFIG", "IMAGE_REFRESH_MAX_WAIT_MS",
            "IMAGE_REFRESH_POLL_MS", "IMAGE_OPERATION_MAX_AGE_MS",
        ):
            if key in os.environ:
                env[key] = os.environ[key]
        env["IMAGE_MANAGER_REPO_ROOT"] = release
        if command == "start-image-manager" and env.get("IMAGE_MANAGER_HOST", "127.0.0.1") not in ("127.0.0.1", "::1"):
            raise ValueError("Image Manager requires a loopback address")
        if command in ("start-image-manager", "run-image-refresh", "watch-image-manager-operation", "idle-container-engine"):
            script = command.removeprefix("start-") + ".mjs"
            return _run_node(node, "deploy/scripts/" + script, cwd=release, settings=env, trees=(tree,), pins=pins)
        if command not in ("wait-rootless-docker", "restore-managed-runtime", "wait-image-manager-http"):
            raise ValueError("Expected a supported legacy unit command")
        if (command == "restore-managed-runtime" and
                release + "/deploy/scripts/security-advisories.mjs" not in tree.digests):
            # Preserve the published runtime on the v1.7.2 compatibility path.
            return
        script = release + "/deploy/scripts/" + command + ".sh"
        with open_sealed(script) as (_, fd), os.fdopen(fd, "rb", closefd=False) as source:
            body = source.read()
        if hashlib.sha256(body).hexdigest() != tree.digests[script]:
            raise ValueError("Selected service script changed")
        # The service receives its settings above before starting Node.
        body = body.replace(b'--env-file-if-exists="$renderer_env"', b'')
        # Keep the generation descriptors in the root shell during worker calls.
        body = body.replace(b'runuser -u ', b'runuser 3<&- 4<&- 5<&- 6<&- 7<&- -u ')
        flags = ["--cold", "--defer-rebuild"] if command == "restore-managed-runtime" else []
        with open_sealed(node, executable=True) as (_, fd):
            tree.revalidate()
            exec_shell(pins, fd, release, ["-eu", "-c", body.decode(), script, *flags], env)


def run_preflight():
    if os.geteuid() != 0:
        raise ValueError("Run update preflight as root")
    path = SERVER + "/deploy/scripts/prepare-legacy-upgrade.py"
    with open_sealed(path) as (_, fd), os.fdopen(fd, "rb", closefd=False) as source:
        module = {"__name__": "preflight", "__file__": path}
        exec(compile(source.read(), path, "exec"), module)
    module["main"](sys.modules[__name__])


def _helper_lock_wait(data):
    try:
        request = json.loads(data.decode("utf-8"))
    except (ValueError, RecursionError):
        return 0
    if request == {"verb": "schedule-manager-restart"}:
        return 60
    if (isinstance(request, dict) and request.get("lockProtocol") == 2
            and request.get("verb") in ("apply-locked", "rollback-locked")):
        # Older controllers do not send a balance. Never extend the host limit.
        remaining = request.get("lockWaitMs", 60000)
        if type(remaining) is int and 0 <= remaining <= 60000:
            return remaining / 1000
    return 0


def main(args):
    """Dispatch fixed host operations with their supported arguments."""
    if args == ["ingress-post-start"]:
        return _scheduled_ingress()
    if args == ["bootstrap-boot"]:
        # With no intent boot has no work. Resume can still have cleanup to do.
        with open_sealed(APP + "/updater", stat.S_ISDIR) as (_, parent):
            if not has_entry(parent, "host-policy-bootstrap.json"):
                return
    data = None
    deadline = None
    if args == ["updater-helper"]:
        data = _helper_input()
        if _status_request(data):
            return
        if wait := _helper_lock_wait(data):
            deadline = time.monotonic() + wait
    # The transient service starts while the manual owner still holds
    # admission. Drop every descriptor between bounded attempts.
    for attempt in range(120):
        # Activation preparation can inspect stdin during a failed attempt.
        if data:
            _replay_helper_input(data)
        delay = 1
        with ExitStack() as stack:
            try:
                locks = admission_locks(stack, args)
            except GenerationBusy as error:
                if args == ["recovery-point", "gc"]:
                    print("Recovery GC deferred: update in progress")
                    return
                if deadline is not None and isinstance(error, _HostLockBusy):
                    delay = min(delay, deadline - time.monotonic())
                    if delay <= 0 or attempt == 119:
                        raise
                elif args != ["bootstrap-resume"] or attempt == 119:
                    raise
            else:
                if args == ["bootstrap-resume"]:
                    # The verifier left its checked directory pinned as cwd.
                    try:
                        if not os.path.samefile(".", os.path.dirname(__file__)):
                            return
                    except FileNotFoundError:
                        return
                with GenerationPins() as pins:
                    pins.admission = locks
                    return dispatch(args, pins)
        time.sleep(delay)


def dispatch(args, pins):
    checked = None
    tools = os.environ.get("LATEX_RENDERER_TOOL_GENERATION")
    if tools and args and args[0] in ("legacy-unit", "backup", "host-boot", "updater-recover"):
        # Boot, recovery, scheduled backup and verification always read every
        # file. A backup request answers a waiting user and only reads the record.
        if args == ["backup", "request"] or args[0] == "legacy-unit" and args[1:] != ["run-update-refresh"]:
            checked = CheckedFiles()
        check_tool_generation(tools, pins, checked=checked)
    match args:
        case ["updater-activation"]:
            activation()
        case ["updater-activation-step"]:
            launch_updater(pins, "activation")
        case ["bootstrap-boot" | "bootstrap-resume" as action]:
            launch_updater(pins, "bootstrap", [action])
        case ["updater-bootstrap", *arguments]:
            launch_updater(pins, "bootstrap", arguments)
        case ["update-preflight"]:
            run_preflight()
        case ["legacy-unit", command]:
            legacy_unit(pins, command, checked)
        case ["mutation-permissions"]:
            mutation_permissions()
        case ["recovery-allowed"]:
            record = preflight_record()
            if record and record.get("phase") != "complete":
                sys.exit(1)
        case ["deployment-driver", driver, root, *arguments]:
            deployment_driver(pins, driver, root, arguments)
        case ["build-store", *roots] if roots and generations(roots) == roots:
            pins.pin(*roots)
            pins.store()
        case ["build-pins", unit, *roots]:
            retain_build(pins, unit, roots)
        case ["isolated-build", unit, directory, version, digest, *credentials]:
            isolated_build(pins, unit, directory, version, digest, credentials)
        case ["deployment-run", user, build, source, *command] if command:
            run_deployment(user, build, source, command)
        case ["setup-check"]:
            with deployment_tools(pins) as (_, _, fd):
                check_setup_node(fd, pins)
        case ["setup-server", *arguments]:
            launch_setup(pins, "server", None, arguments)
        case ["setup", operation, release, *arguments]:
            launch_setup(pins, operation, release, arguments)
        case ["corepack-check"]:
            check_managed_corepack(pins)
        case ["recovery-runtime", release, node, manifest, mode, operation, *image] if (
                re.fullmatch(r"[0-9]+:[0-9]+", node) and re.fullmatch("[a-f0-9]{64}", manifest)):
            launch_recovery(["host-boot", "runtime", *args[1:]], pins)
        case ["runtime-refresh"] | ["runtime-refresh", "--recover"]:
            launch_recovery(args, pins)
        case ["host-boot", action] if action in ("provision", "auth", "finish"):
            launch_recovery(args, pins)
        case ["check-release", name] if re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*|\.pending-[A-Za-z0-9._-]+", name):
            release = APP + "/releases/" + name
            pins.pin(release)
            tree, predecessor = check_recovery_release(release)
            trees = (predecessor, tree) if predecessor else (tree,)
            encode_manifest(module_manifest(trees), publication=True)
        case ["recovery-point", verb] if verb in ("status", "create", "gc"):
            launch_updater(pins, "points", args[1:])
        case ["recovery-point", "acknowledge", point] if re.fullmatch(r"rp-[0-9]{13}-[a-f0-9]{12}", point):
            launch_updater(pins, "points", args[1:])
        case ["updater-helper"]:
            _update_helper(pins)
        case [verb] if verb in {"updater-" + name for name in (
                "status", "controller", "prepare", "resume", "check", "activate", "recover")}:
            launch_updater(pins, verb.removeprefix("updater-"))
        case ["install-updater", source]:
            launch_installer(pins, source, False)
        case ["rollback-updater"]:
            launch_installer(pins, None, True)
        case ["backup", action] if action in ("request", "verify-latest", "--retention-only", "--create-only"):
            launch_backup(pins, action, checked)
        case ["server-help"]:
            server = check_code_tree(SERVER)
            node = os.path.dirname(SERVER) + "/runtime/bin/node"
            _run_node(node, "deploy/scripts/n624-latex-server.mjs", ("setup", "--help"),
                      cwd=SERVER, trees=(server,))
        case _:
            raise ValueError("Expected a supported host runtime operation and arguments")


def cli(args):
    if args == ["ingress-post-start"]:
        try:
            return main(args)
        except _ExpiredIngress:
            print("HTTPS recovery handoff expired or changed. Review the retained decision.", file=sys.stderr)
            sys.exit(os.EX_CONFIG)
        except _IngressConflict:
            sys.exit("HTTPS recovery found conflicting or changed files. Review the pending transaction and installed units.")
        except GenerationBusy:
            print("HTTPS verification deferred. Host mutation or recovery is busy.", file=sys.stderr)
            sys.exit(os.EX_TEMPFAIL)
        except Exception:
            sys.exit("HTTPS recovery could not verify the owner, transaction or serving generation. Review pending recovery.")
    try:
        main(args)
    except GenerationBusy as error:
        print(error, file=sys.stderr)
        sys.exit(os.EX_TEMPFAIL)
    except (OSError, ValueError) as error:
        if args == ["update-preflight"]:
            sys.exit(str(error))
        sys.exit(f"{error}. {REPAIR}")


if __name__ == "__main__":
    cli(sys.argv[1:])
