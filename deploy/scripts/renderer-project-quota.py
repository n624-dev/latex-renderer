"""Read the active project quota of the prepared renderer workspace."""
import ctypes
import fcntl
import json
import os
import socket
import stat
import struct
import sys

SOCKET = "/run/latex-renderer-output-quota.sock"
STATE = "/var/lib/latex-renderer-output-backend.json"
SCOPED_POOL = "/var/lib/latex-renderer/output-storage/.latex-renderer-output/work"


def prepared_pool():
    with open(STATE, "rb", opener=lambda path, flags: os.open(path, flags | os.O_NOFOLLOW | os.O_NONBLOCK)) as state:
        info = os.fstat(state.fileno())
        if (info.st_uid != 0 or info.st_mode & 0o022 or info.st_nlink != 1
                or not stat.S_ISREG(info.st_mode) or info.st_size > 16384):
            raise ValueError("Untrusted output preparation record")
        record = json.loads(state.read(16384))
    backend = record.get("backend")
    if backend == "ext4-loop":
        return "/var/lib/latex-renderer-output/work"
    if backend in ("ext4-project", "xfs-project"):
        pool = record["pool"]
        if os.path.isabs(pool) and os.path.basename(pool) == ".renderer-output-work":
            return pool
    if backend == "external-storage" and record["scoped"]["quota"]["kind"] == "project":
        return SCOPED_POOL
    raise ValueError("No project workspace was prepared")


def read_quota(path):
    # Linux quotactl_fd uses the same syscall number on amd64 and arm64.
    # Query the pinned mount without requiring access to its block device.
    if os.uname().machine not in ("x86_64", "aarch64"):
        raise ValueError("Unsupported project quota query architecture")
    libc = ctypes.CDLL(None, use_errno=True)

    def query(fd, command, project, data):
        if libc.syscall(443, fd, (command << 8) | 2, project, ctypes.byref(data)) != 0:
            error = ctypes.get_errno()
            raise OSError(error, os.strerror(error))

    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        info = os.fstat(fd)
        attributes = fcntl.ioctl(fd, 0x801C581F, bytes(28))  # FS_IOC_FSGETXATTR
        flags, _, _, project, _ = struct.unpack_from("=5I", attributes)
        if info.st_uid != 0 or not project or not flags & 0x200:  # FS_XFLAG_PROJINHERIT
            raise ValueError("Output project inheritance is inactive")
        # Realtime XFS allocations have their own block quota.
        if flags & (0x1 | 0x100):
            raise ValueError("Realtime project output is unsupported")
        state = ctypes.create_string_buffer(256)
        state[0] = b"\x01"  # FS_QSTATV_VERSION1
        query(fd, 0x5808, 0, state)  # Q_XGETQSTATV
        (quota_flags,) = struct.unpack_from("=H", state, 2)
        quota = ctypes.create_string_buffer(128)
        query(fd, 0x5803, project, quota)  # Q_XGETQUOTA
        hard_blocks, _, hard_inodes = struct.unpack_from("=3Q", quota, 8)
        return {
            "device": str(info.st_dev),
            "inode": str(info.st_ino),
            "project": str(project),
            "enforced": quota_flags & 0x30 == 0x30,
            "hardBytes": str(hard_blocks * 512),
            "hardInodes": str(hard_inodes),
        }
    finally:
        os.close(fd)


def main():
    if sys.argv[1:] == ["serve"]:
        # The client supplies no inputs. The socket serves a fresh read of
        # only the workspace named by root-owned output preparation.
        print(json.dumps(read_quota(prepared_pool())))
    elif sys.argv[1:] == ["client"]:
        with socket.socket(socket.AF_UNIX) as client:
            client.settimeout(1)
            client.connect(SOCKET)
            _, uid, _ = struct.unpack("=3i", client.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
            if uid != 0:
                raise ValueError("Unexpected output quota socket owner")
            with client.makefile("rb") as response:
                sys.stdout.buffer.write(response.read(1024))
    elif len(sys.argv) == 3 and sys.argv[1] == "read":
        print(json.dumps(read_quota(sys.argv[2])))
    else:
        raise ValueError("Unknown project quota query")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError) as error:
        sys.exit(str(error))
