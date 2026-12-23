"""Keep SQLite's WAL files available to jobs with read-only mounts."""
import os
from pathlib import Path
import signal
import socket
import sqlite3
import sys


# Opening alone does not initialize the WAL. Finish the read before notifying
# systemd so checkpoints can advance while the connection stays open. SQLite
# needs exclusive access to the main file to remove the WAL on last close.
database = sqlite3.connect(Path(sys.argv[1]).as_uri() + "?mode=ro", uri=True, timeout=30)
database.execute("PRAGMA schema_version").fetchall()

address = os.environ["NOTIFY_SOCKET"]
if address.startswith("@"):
    address = "\0" + address[1:]
with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as notify:
    notify.sendto(b"READY=1", address)
signal.pause()
