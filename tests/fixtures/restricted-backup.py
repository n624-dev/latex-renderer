"""Exercise the installed reader and backup commands in a disposable WAL directory."""
import fcntl
import os
from pathlib import Path
import shutil
import socket
import sqlite3
import subprocess
import sys
import time

database = Path(os.environ["DATABASE_PATH"])
destination = Path(os.environ["BACKUP_DIRECTORY"])
temporary = Path(os.environ["TMPDIR"])
temporary.mkdir()
database.chmod(0o660)
sidecars = [Path(str(database) + suffix) for suffix in ("-wal", "-shm")]
assert not any(path.exists() for path in sidecars)
os.umask(0o077)

# Use the unit's mount restriction where user namespaces are enabled. Else
# remove directory write access for the unprivileged test account.
mount = ["bwrap", "--die-with-parent", "--ro-bind", "/", "/", "--dev", "/dev"]
bind = shutil.which("bwrap") and subprocess.run(
    [*mount, "true"], stderr=subprocess.DEVNULL).returncode == 0
backup = [sys.argv[1], "deploy/scripts/backup.mjs"]
reader = ["/usr/bin/python3", "-I", "-B", "-S", "deploy/scripts/sqlite-wal-reader.py", str(database)]
if bind:
    backup = [*mount, "--bind", destination, destination, "--bind", temporary, temporary, *backup]
    reader = [*mount, "--bind", database.parent, database.parent, "--ro-bind", database, database, *reader]
else:
    if os.geteuid() == 0:
        backup = ["setpriv", "--bounding-set=-dac_override,-dac_read_search", *backup]
    database.parent.chmod(0o550)
try:
    failed = subprocess.run(backup, capture_output=True, text=True, timeout=10)
    assert failed.returncode and "projectSourceRows" in failed.stderr, failed.stderr
    # EROFS gives SQLITE_CANTOPEN. EACCES can give SQLITE_READONLY_DIRECTORY.
    codes = (14,) if bind else (14, 1544)
    assert any(f"errcode: {code}," in failed.stderr for code in codes), failed.stderr
finally:
    if not bind:
        database.parent.chmod(0o700)

with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as notify:
    name = "wal-test-" + str(os.getpid())
    notify.bind("\0" + name)
    notify.settimeout(5)
    holder = subprocess.Popen(reader, env={**os.environ, "NOTIFY_SOCKET": "@" + name})
    try:
        assert notify.recv(128) == b"READY=1"
        if not bind:
            database.parent.chmod(0o550)
        if sys.argv[2] == "idle":
            subprocess.run(backup, check=True, timeout=15)
        else:
            # Stop between estimation and VACUUM using the real cleanup guard.
            os.environ["BACKUP_SOURCE_COORDINATION_DIR"] = str(temporary)
            with (temporary / "snapshot.lock").open("w") as guard:
                fcntl.flock(guard, fcntl.LOCK_EX)
                job = subprocess.Popen(backup)
                try:
                    deadline = time.monotonic() + 10
                    while not any(temporary.glob("latex-renderer-backup-*")):
                        assert job.poll() is None and time.monotonic() < deadline
                        time.sleep(.01)
                    writer = sqlite3.connect(database, isolation_level=None)
                    writer.execute("CREATE TABLE generations(value INTEGER)")
                    assert writer.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone() == (0, 0, 0)
                    writer.close()
                    # Last writer close must leave coordination intact.
                    assert all(path.exists() for path in sidecars)
                    writer = sqlite3.connect(database, isolation_level=None)
                    writer.executescript("""
                        BEGIN; INSERT INTO generations VALUES (1), (1); COMMIT;
                        BEGIN; UPDATE generations SET value=2;
                    """)
                    fcntl.flock(guard, fcntl.LOCK_UN)
                    assert job.wait(timeout=15) == 0
                    writer.commit()
                    writer.close()
                finally:
                    if job.poll() is None:
                        job.kill()
                        job.wait()
    finally:
        if not bind:
            database.parent.chmod(0o700)
        holder.terminate()
        holder.wait(timeout=5)
