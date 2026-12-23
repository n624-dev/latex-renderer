#!/usr/bin/python3 -IBS
"""Install the pinned regular-file GitHub CLI verifier."""
import sys

if not (sys.flags.isolated and sys.flags.dont_write_bytecode and sys.flags.no_site):
    sys.exit("Start with /usr/bin/python3 -I -B -S")

from contextlib import contextmanager
import fcntl
import hashlib
import os
import platform
import re
import shutil
import signal
import stat
import subprocess
import tarfile
import time
from tempfile import mkdtemp
from types import ModuleType

VERSION = "2.98.0"
LOCK_TIMEOUT = 30
ASSETS = {
    "x86_64": ("amd64", "3b8ac6b30336802fc1a858d7c084e11cdf24ac1a761ca90b68022d7d729208de"),
    "aarch64": ("arm64", "cf689084f3a3618f7eae4a2420d335d74626d65f5e594b9828d125d69f800d86"),
}

BINARY_SHA256 = {
    "amd64": "62885b97de6a0cd85e616cdd94bcda908bf5cf1018094385892b05cea3537163",
    "arm64": "4077aa6d52198268c228121ca125a92a6e9e319fdd72ac425040bc668b6916f2",
}


def load_runtime():
    """Load the sibling module from the sealed installation directory."""
    directory = os.path.dirname(__file__)
    parts = directory.split("/")[1:]
    if not directory.startswith("/") or any(part in ("", ".", "..") for part in parts):
        raise ValueError("Expected an absolute package directory")
    if parts and parts[0] in ("proc", "dev", "sys"):
        raise ValueError("Expected a host package directory")
    name = "privileged-runtime.py"
    path = os.path.join(directory, name)
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC
    fd = os.open("/", flags | os.O_DIRECTORY)
    try:
        for part in parts:
            assert_package_entry(os.fstat(fd), stat.S_ISDIR)
            child = os.open(part, flags | os.O_DIRECTORY, dir_fd=fd)
            os.close(fd)
            fd = child
        assert_package_entry(os.fstat(fd), stat.S_ISDIR)
        info = os.stat(name, dir_fd=fd, follow_symlinks=False)
        assert_package_entry(info, stat.S_ISREG)
        with os.fdopen(os.open(name, flags | os.O_NONBLOCK, dir_fd=fd), "rb") as source:
            opened = os.fstat(source.fileno())
            assert_package_entry(opened, stat.S_ISREG)
            if not os.path.samestat(info, opened):
                raise ValueError("Package module changed during validation")
            code = compile(source.read(), path, "exec")
    finally:
        os.close(fd)
    module = ModuleType("privileged_runtime")
    module.__file__ = path
    exec(code, vars(module))
    return module


def assert_package_entry(info, kind):
    if not kind(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022:
        raise ValueError("Expected a sealed root-owned package installation")


def download(url, destination, stage, environment):
    try:
        subprocess.run(
            [
                "/usr/bin/curl", "-q", "--proto", "=https", "--proto-redir", "=https",
                "--tlsv1.2", "--fail", "--location", "--silent", "--output",
                destination, "--", url,
            ],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            cwd=stage, env=environment, timeout=120, check=True,
        )
    except subprocess.SubprocessError:
        raise ValueError("Could not download the pinned GitHub CLI") from None


def extract(asset, digest, member, staged):
    with open(asset, "rb") as source:
        if hashlib.file_digest(source, "sha256").hexdigest() != digest:
            raise ValueError("The GitHub CLI download failed its pinned SHA-256 check")
        source.seek(0)
        with tarfile.open(fileobj=source, mode="r:gz") as archive:
            entry = archive.getmember(member)
            if not entry.isfile():
                raise ValueError("Expected a regular GitHub CLI archive member")
            with archive.extractfile(entry) as binary, open(staged, "xb") as output:
                shutil.copyfileobj(binary, output)
                os.fchown(output.fileno(), 0, 0)
                os.fchmod(output.fileno(), 0o755)


def probe(fd, state, environment):
    environment = environment | {
        "HOME": state, "GH_CONFIG_DIR": state, "GH_PROMPT_DISABLED": "1",
        "GH_TELEMETRY": "disabled", "XDG_CONFIG_HOME": state, "XDG_CACHE_HOME": state,
        "XDG_STATE_HOME": state, "XDG_DATA_HOME": state,
    }
    executable = f"/proc/self/fd/{fd}"
    try:
        options = {
            "env": environment, "cwd": state, "pass_fds": (fd,),
            "stdin": subprocess.DEVNULL, "stderr": subprocess.DEVNULL,
            "timeout": 5, "check": True,
        }
        result = subprocess.run([executable, "--version"], stdout=subprocess.PIPE, **options)
        version = re.escape(VERSION.encode("ascii"))
        if re.match(rb"gh version v?" + version + rb"(?:\s|$)", result.stdout) is None:
            raise ValueError("The staged GitHub CLI did not report the pinned version")
        subprocess.run(
            [executable, "attestation", "verify", "--help"], stdout=subprocess.DEVNULL, **options,
        )
    except subprocess.SubprocessError:
        raise ValueError("The staged GitHub CLI cannot verify attestations") from None


class UnrestoredEntry(OSError):
    """The private stage still contains the previous verifier entry."""


def publish(stage_fd, directory_fd, name, stage):
    try:
        os.link(name, "previous", src_dir_fd=directory_fd, dst_dir_fd=stage_fd, follow_symlinks=False)
        previous = True
    except FileNotFoundError:
        previous = False
    os.fsync(stage_fd)

    os.replace("gh", name, src_dir_fd=stage_fd, dst_dir_fd=directory_fd)
    try:
        os.fsync(directory_fd)
    except OSError:
        try:
            if previous:
                os.replace("previous", name, src_dir_fd=stage_fd, dst_dir_fd=directory_fd)
            else:
                os.unlink(name, dir_fd=directory_fd)
        except OSError:
            if previous:
                raise UnrestoredEntry(f"Previous GitHub CLI entry retained at {stage}/previous") from None
            raise
        os.fsync(directory_fd)
        raise


def install(runtime, destination):
    with prepare(runtime, destination) as commit:
        commit()


@contextmanager
def prepare(runtime, destination):
    """Keep the checked verifier and installation lock until publication."""
    if os.geteuid() != 0:
        raise ValueError("GitHub CLI installation requires root")
    machine = platform.machine()
    if machine not in ASSETS:
        raise ValueError("Unsupported GitHub CLI architecture")
    cpu, digest = ASSETS[machine]
    directory, name = os.path.split(destination)
    with runtime.open_sealed(directory, stat.S_ISDIR) as (_, fd):
        lock = ".latex-renderer-gh-lock"
        try:
            os.mkdir(lock, 0o700, dir_fd=fd)
        except FileExistsError:
            pass
        with runtime.open_sealed(os.path.join(directory, lock), stat.S_ISDIR) as (_, lock_fd):
            if stat.S_IMODE(os.fstat(lock_fd).st_mode) not in (0o700, 0o2700):
                raise ValueError("Expected a private root-owned GitHub CLI lock")
            deadline = time.monotonic() + LOCK_TIMEOUT
            while True:
                try:
                    fcntl.flock(lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    break
                except BlockingIOError:
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        raise TimeoutError("Timed out acquiring the GitHub CLI installation lock") from None
                    time.sleep(min(remaining, 0.1))
            yield from install_locked(runtime, directory, fd, name, cpu, digest)


def reusable(runtime, path, digest, state):
    try:
        with runtime.open_sealed(path, executable=True) as (_, fd):
            info = os.fstat(fd)
            if (info.st_gid != 0 or stat.S_IMODE(info.st_mode) != 0o755
                    or runtime.sha256(fd) != digest):
                return False
            probe(fd, state, runtime.clean_environment())
            return runtime.file_version(info) == runtime.file_version(os.lstat(path))
    except (FileNotFoundError, ValueError):
        return False


def reclaim_stages(runtime, fd):
    # The directory flock is shared with install-github-cli.sh. Recognize
    # both stage formats, and retain even a dangling previous symlink.
    for name in os.listdir(fd):
        if not re.fullmatch(r"\.latex-renderer-gh\.(?:[A-Za-z0-9]{6}|[a-z0-9_]{8})", name):
            continue
        info = os.stat(name, dir_fd=fd, follow_symlinks=False)
        if (not stat.S_ISDIR(info.st_mode) or info.st_uid != 0
                or stat.S_IMODE(info.st_mode) not in (0o700, 0o2700)):
            continue
        if not runtime.has_entry(fd, name + "/previous"):
            shutil.rmtree(name, dir_fd=fd)


def install_locked(runtime, directory, fd, name, cpu, digest):
    reclaim_stages(runtime, fd)
    retain_stage = False
    stage = mkdtemp(prefix=".latex-renderer-gh.", dir=directory)
    try:
        os.chmod(stage, 0o700)
        state = os.path.join(stage, "state")
        os.mkdir(state, 0o700)
        binary_digest = BINARY_SHA256[cpu]
        if reusable(runtime, os.path.join(directory, name), binary_digest, state):
            yield lambda: None
            return
        archive_root = f"gh_{VERSION}_linux_{cpu}"
        asset = os.path.join(stage, "asset.tar.gz")
        url = f"https://github.com/cli/cli/releases/download/v{VERSION}/{archive_root}.tar.gz"
        download(url, asset, stage, runtime.clean_environment())
        staged = os.path.join(stage, "gh")
        extract(asset, digest, f"{archive_root}/bin/gh", staged)
        os.unlink(asset)
        with (
            runtime.open_sealed(stage, stat.S_ISDIR) as (_, stage_fd),
            runtime.open_sealed(staged, executable=True) as (_, binary_fd),
        ):
            if runtime.sha256(binary_fd) != binary_digest:
                raise ValueError("The GitHub CLI binary failed its pinned SHA-256 check")
            probe(binary_fd, state, runtime.clean_environment())
            shutil.rmtree(state)
            os.fsync(binary_fd)

            def commit():
                nonlocal retain_stage
                if not os.path.samestat(os.fstat(binary_fd), os.stat("gh", dir_fd=stage_fd, follow_symlinks=False)):
                    raise ValueError("Staged GitHub CLI changed during validation")
                signals = {signal.SIGINT, signal.SIGTERM, signal.SIGHUP}
                mask = signal.pthread_sigmask(signal.SIG_BLOCK, signals)
                try:
                    publish(stage_fd, fd, name, stage)
                except UnrestoredEntry:
                    retain_stage = True
                    raise
                finally:
                    signal.pthread_sigmask(signal.SIG_SETMASK, mask)

            yield commit
    finally:
        if not retain_stage:
            shutil.rmtree(stage)


def main():
    if len(sys.argv) != 1:
        raise ValueError("Run install-github-cli.py without arguments")
    runtime = load_runtime()
    install(runtime, runtime.GH)
    print("Installed the sealed GitHub CLI verifier.")


def interrupted(signum, _frame):
    raise SystemExit(128 + signum)


if __name__ == "__main__":
    for signum in (signal.SIGHUP, signal.SIGINT, signal.SIGTERM):
        signal.signal(signum, interrupted)
    try:
        main()
    except (OSError, ValueError, KeyError, tarfile.TarError) as error:
        sys.exit(str(error))
