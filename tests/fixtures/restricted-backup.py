"""Exercise the installed reader and backup commands in a disposable WAL directory."""
import fcntl
import os
from pathlib import Path
import shlex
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
# Stop host preparation after unit publication with the predecessor still
# selected. Run the installed command without access to a new release tree.
system = temporary / "systemd/system"
system.mkdir(parents=True)
current = temporary / "current"
current.symlink_to("predecessor")
(temporary / "predecessor").mkdir()
prepare = Path("deploy/scripts/prepare-host.sh").read_text()
publish = prepare[prepare.index("# Publish the self-contained reader"):prepare.index("if ! command -v sudo")]
# Model root ownership with the fixture account, retaining the real directory mode check.
assert publish.count("0:0:7[05][05]") == 1
publish = publish.replace("0:0:7[05][05]", f"{os.geteuid()}:{os.getegid()}:7[05][05]")
subprocess.run(["/bin/sh", "-eu", "-c", """
install() {
    test "$1 $2 $3 $4 $5 $6" = '-o root -g root -m 0644'
    shift 6
    if [ "${1##*/}" = "$reader" ]; then test ! -e "$system/$reader"; fi
    if grep -Eq '^(Requires|Wants)=latex-renderer-sqlite-wal-reader.service' "$1"; then
        test -s "$system/$reader"
    fi
    command install -m 0644 "$@"
}
""" + publish.replace("/etc/systemd", shlex.quote(str(system.parent)))], check=True,
    env={**os.environ, "source_root": os.getcwd(), "application_rollback": "", "system": str(system)})
timer = "latex-renderer-ingress-completion.timer"
assert os.readlink(system / "timers.target.wants" / timer) == f"../{timer}"
assert (system / timer).is_file()
unit = (system / "latex-renderer-sqlite-wal-reader.service").read_text().replace("\\\n", " ")
assert "Requires=latex-renderer-sqlite-wal-reader.service" in (system / "latex-renderer-backup.service").read_text()
reader = shlex.split(next(line[10:] for line in unit.splitlines() if line.startswith("ExecStart=")))
assert reader[:5] == ["/usr/bin/python3", "-I", "-B", "-S", "-c"]
assert reader[-1] == "/var/lib/latex-renderer/renderer.sqlite3"
reader[-1] = str(database)
if bind:
    backup = [*mount, "--bind", destination, destination, "--bind", temporary, temporary, *backup]
    reader = [*mount, "--bind", database.parent, database.parent, "--ro-bind", database, database, *reader]
else:
    if os.geteuid() == 0:
        backup = ["setpriv", "--bounding-set=-dac_override,-dac_read_search", *backup]
    database.parent.chmod(0o550)
try:
    failed = subprocess.run(backup, capture_output=True, text=True, timeout=10)
    assert failed.returncode and "backup-boundary.mjs" in failed.stderr, failed.stderr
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
    holder = subprocess.Popen(reader, cwd=current, env={**os.environ, "NOTIFY_SOCKET": "@" + name})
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
