"""Diagnosis of the installed Worker's individual reader mounts."""
import errno
import grp
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import select
import signal
import stat
import struct
import subprocess
import sys

PAIR = ("font-inspector", "font-structure")
ACL = "system.posix_acl_access"


def mapped(kind, worker, number):
    # Same rootless mapping as configure-renderer-storage-acl.sh.
    for line in Path("/etc/sub" + kind).read_text().splitlines():
        name, base, count = line.split(":")
        if name in ("latex-render-worker", str(worker)):
            assert 0 < number <= int(count) and int(base) > 0
            return int(base) + number - 1
    raise RuntimeError("Missing Worker subordinate range")


def mapping(process, kind, number):
    for line in (process / (kind + "_map")).read_text().splitlines():
        first, base, count = map(int, line.split())
        if first <= number < first + count:
            return base + number - first
    return None


def daemon_mapping(worker, uid, gid, host_uid, host_gid):
    # In compact mode the engine can still be asleep before the first job.
    for process in Path("/proc").glob("[0-9]*"):
        try:
            if ((process / "comm").read_bytes().strip() == b"dockerd"
                    and mapping(process, "uid", 0) == worker):
                if (mapping(process, "uid", uid), mapping(process, "gid", gid)) == (host_uid, host_gid):
                    return "matched"
                return "mismatch"
        except (FileNotFoundError, PermissionError, ProcessLookupError):
            continue
    return "unobserved"


def inspect(pid):
    assert os.getuid() == 0 and pid > 1
    proc = Path("/proc") / str(pid)
    worker = pwd.getpwnam("latex-render-worker").pw_uid
    group = grp.getgrnam("latex-renderer").gr_gid
    fields = dict(line.split(":", 1) for line in (proc / "status").read_text().splitlines())
    assert worker and group and int(fields["Uid"].split()[1]) == worker
    assert int(fields["Gid"].split()[1]) == group
    root = Path("/opt/latex-renderer/current").resolve(strict=True)
    assert (proc / "cwd").resolve(strict=True) == root
    env = dict(part.split("=", 1) for part in (proc / "environ").read_text().split("\0") if "=" in part)
    uid = int(env.get("RENDERER_CONTAINER_UID", "10000"))
    gid = int(env.get("RENDERER_CONTAINER_GID", "10000"))
    host_uid = mapped("uid", worker, uid)
    host_gid = mapped("gid", worker, gid)
    assert host_uid != worker and host_gid != group
    report = dict(pid=pid, worker=worker, group=group, uid=uid, gid=gid,
                  mappedUid=host_uid, mappedGid=host_gid,
                  daemonMapping=daemon_mapping(worker, uid, gid, host_uid, host_gid),
                  rootless=env.get("DOCKER_HOST") == f"unix:///run/user/{worker}/docker.sock"
                  and "DOCKER_CONTEXT" not in env,
                  seccomp=env.get("RENDERER_SECCOMP_PROFILE") == "/etc/latex-renderer/seccomp.json",
                  apparmor=bool(env.get("RENDERER_APPARMOR_PROFILE")),
                  timeout=int(env["RENDERER_JOB_TIMEOUT_SECONDS"]), mounts={})
    del env
    # O_PATH pins the exact inodes without obtaining any read handle. Reopen
    # via /proc after dropping privileges: bind mounting a single file does
    # not require search permission on the source's ancestor directories.
    paths = {"node": (proc / "exe").resolve(strict=True)}
    for name in (*PAIR, "font-load-probe", "font-archive", "font-zip", "font-debian"):
        paths[name] = root / "packages/renderer-core/dist" / (name + ".js")
    paths["source-path"] = root / "packages/shared/dist/source-path.js"
    paths["server-icon"] = root / "deploy/scripts/server-icon.mjs"
    handles = {}
    try:
        for name, path in paths.items():
            fd = os.open(path, os.O_PATH | os.O_NOFOLLOW)
            info = os.fstat(fd)
            assert stat.S_ISREG(info.st_mode)
            handles[name] = fd
            report["mounts"][name] = dict(uid=info.st_uid, gid=info.st_gid,
                                         mode=format(stat.S_IMODE(info.st_mode), "04o"))
        # Exec after setuid so the parent's /proc/self/fd permissions
        # cannot be mistaken for a denial by the bind mount.
        child = subprocess.run(
            [sys.executable, "-I", "-B", "-S", "-c", REOPEN],
            input=json.dumps([report, handles]), text=True, stdout=subprocess.PIPE,
            user=host_uid, group=host_gid, extra_groups=[], pass_fds=tuple(handles.values()),
            env={}, cwd="/", timeout=5, check=True)
        return json.loads(child.stdout)
    finally:
        for fd in handles.values():
            os.close(fd)


REOPEN = """
import json, os, sys
report, handles = json.load(sys.stdin)
assert os.geteuid() == report["mappedUid"] and os.getegid() == report["mappedGid"]
assert not os.getgroups()
for name, fd in handles.items():
    pinned = "/proc/self/fd/" + str(fd)
    entry = report["mounts"][name]
    try:
        reader = os.open(pinned, os.O_RDONLY | os.O_NONBLOCK)
    except PermissionError as error:
        entry.update(readable=False, errno=error.errno)
    else:
        assert os.path.samestat(os.fstat(fd), os.fstat(reader))
        assert os.read(reader, 1)
        os.close(reader)
        entry["readable"] = True
    if name == "node":
        entry["executable"] = os.access(pinned, os.X_OK)
    os.close(fd)
print(json.dumps(report))
"""


def no_acl(fd):
    try:
        os.getxattr(fd, ACL)
    except OSError as error:
        if error.errno == errno.ENODATA:
            return True
        raise
    return False


def reader_acl(uid):
    # Linux POSIX ACL v2, set atomically by descriptor without chmod fallback.
    # Keep owner rw-, group r--, mask r-- and other ---.
    nobody = 0xffffffff
    entries = [(1, 6, nobody), (2, 4, uid), (4, 4, nobody),
               (16, 4, nobody), (32, 0, nobody)]
    return struct.pack("<I", 2) + b"".join(struct.pack("<HHI", *entry) for entry in entries)


def temporary_read(handles, uid, changed, restored, retry):
    assert tuple(handles) == PAIR
    acl = reader_acl(uid)
    try:
        for name, fd in handles.items():
            assert no_acl(fd)
            os.setxattr(fd, ACL, acl, os.XATTR_CREATE)
            changed.append(name)
            assert os.getxattr(fd, ACL) == acl
        retry()
    finally:
        for name in reversed(changed):
            fd = handles[name]
            try:
                os.removexattr(fd, ACL)
                if no_acl(fd) and stat.S_IMODE(os.fstat(fd).st_mode) == 0o640:
                    restored.append(name)
            except OSError:
                continue


def guard(pid, release, uid, gid):
    assert re.fullmatch(r"v1\.13\.0-rc\.[1-9][0-9]*-[a-f0-9]{12}", release)
    root = Path("/opt/latex-renderer/releases") / release
    before = inspect(pid)
    assert Path("/opt/latex-renderer/current").resolve(strict=True) == root
    assert before["daemonMapping"] == "matched" and before["rootless"]
    assert before["seccomp"] and not before["apparmor"] and before["timeout"] == 180
    assert (uid, gid) == (before["mappedUid"], before["mappedGid"])
    assert uid >= 65536 and gid >= 65536 and before["uid"] == before["gid"] == 10000
    assert before["mounts"]["node"]["executable"] and before["mounts"]["node"]["readable"]
    assert all(before["mounts"][name].get("errno") == errno.EACCES for name in PAIR)
    handles = {}
    changed = []
    restored = []
    hashes = {}
    # EOF on driver death and an independent deadline both end the grant.
    # Defer signals across the critical section including partial rollback.
    previous = signal.pthread_sigmask(signal.SIG_BLOCK, {signal.SIGINT, signal.SIGTERM, signal.SIGHUP})
    step = "pin"
    def retry():
        nonlocal step
        step = "reopen"
        during = inspect(pid)
        for name in PAIR:
            assert during["mounts"][name]["readable"]
            path = root / "packages/renderer-core/dist" / (name + ".js")
            assert os.path.samestat(os.fstat(handles[name]), path.stat())
            during["mounts"][name] = before["mounts"][name]
        assert during == before
        step = "retry"
        print(json.dumps(dict(readable=list(PAIR), hashes=hashes)), flush=True)
        if not select.select([0], [], [], 210)[0]:
            step = "expired"
            raise TimeoutError()
        step = "closed"

    try:
        for name in PAIR:
            path = root / "packages/renderer-core/dist" / (name + ".js")
            assert path.resolve(strict=True) == path
            fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            handles[name] = fd
            info = os.fstat(fd)
            assert stat.S_ISREG(info.st_mode) and info.st_nlink == 1
            assert info.st_uid == 0 and info.st_gid == before["group"]
            assert stat.S_IMODE(info.st_mode) == 0o640 and no_acl(fd)
            with os.fdopen(os.dup(fd), "rb") as source:
                hashes[name] = hashlib.sha256(source.read()).hexdigest()
        step = "grant"
        temporary_read(handles, uid, changed, restored, retry)
    finally:
        for fd in handles.values():
            os.close(fd)
        restored_ok = len(restored) == len(changed) and inspect(pid) == before
        print(json.dumps(dict(step=step, granted=changed, restored=restored_ok)), flush=True)
        signal.pthread_sigmask(signal.SIG_SETMASK, previous)
        assert restored_ok


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Assertions required")
    if len(sys.argv) == 2:
        print(json.dumps(inspect(int(sys.argv[1]))))
    else:
        assert len(sys.argv) == 6 and sys.argv[2] == "guard"
        guard(int(sys.argv[1]), sys.argv[3], int(sys.argv[4]), int(sys.argv[5]))
