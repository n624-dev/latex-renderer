"""Run inside a disposable, preflighted Debian VM with the signed CLI installed.

Start the manager (and listener for compact), create /run/disposable-preflight-guest
and run /usr/bin/python3 -I -B -S bootstrap-interruption.py VERSION as root with a newer
published VERSION. The guest needs the normal release download and verifier.
Use a fresh VM snapshot per invocation. Only the manual publisher receives SIGKILL.
"""
import base64
import http.client
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
import time

UPDATER = Path("/opt/latex-renderer/updater")
INTENT = UPDATER / "host-policy-bootstrap.json"
IMAGE = UPDATER / "host-policy-verified.json"
STATE = UPDATER / "state.json"
MANAGER = "latex-renderer-update-manager.service"
LISTENER = "latex-renderer-update-manager.socket"


def ctl(*args):
    return subprocess.check_output(["/usr/bin/systemctl", *args], text=True, timeout=10).strip()


def check_recovery(slot, compact, enabled):
    """Observe only. Systemd must restore the transport before any HTTP probe."""
    deadline = time.monotonic() + 240
    while time.monotonic() < deadline:
        if (not INTENT.exists() and not (UPDATER / "bootstrap-recovery").exists()
                and ctl("show", MANAGER, "-p", "ActiveState", "--value") == "active"
                and "updater-bootstrap" not in ctl("list-units", "--all", "--no-legend")):
            break
        time.sleep(1)
    else:
        raise TimeoutError("Updater recovery did not finish")
    units = Path("/etc/systemd/system")
    assert not list(units.rglob("*updater-bootstrap*"))
    assert "updater-bootstrap" not in ctl("list-units", "--all", "--no-legend")
    state = json.loads(STATE.read_bytes())
    assert state["current"] == slot and state["candidate"] is None and state["pending"] is None
    assert (ctl("show", LISTENER, "-p", "ActiveState", "--value") == "active") == compact
    assert ctl("show", LISTENER, "-p", "UnitFileState", "--value") == enabled
    for path, entry in json.loads(IMAGE.read_bytes()).items():
        if path.startswith("/usr/local/libexec/"):
            assert Path(path).read_bytes() == base64.b64decode(entry["data"]), path
    pid = ctl("show", MANAGER, "-p", "MainPID", "--value")
    assert Path(f"/proc/{pid}/cwd").resolve() == UPDATER / "slots" / slot
    token = Path("/etc/latex-renderer/secrets/update-manager-token").read_text().strip()
    with socket.socket(socket.AF_UNIX) as client:
        client.settimeout(15)
        client.connect("/run/latex-renderer/update-manager.sock")
        client.sendall(f"GET /v1/state HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\nAuthorization: Bearer {token}\r\n\r\n".encode())
        response = http.client.HTTPResponse(client)
        response.begin()
        assert response.status == 200
        state = json.load(response)
        assert state["updater"]["running"]["slotId"] == slot and not state["activeOperationId"]


def probe(version):
    if os.getuid() or not Path("/run/disposable-preflight-guest").is_file():
        raise RuntimeError("Requires a disposable systemd guest")
    package = Path("/usr/lib/n624-latex/server/deploy/scripts/host-mutation-boot.mjs")
    original = package.read_text()
    boundary = "await reconcile(path, entry, publish);"
    assert original.count(boundary) == 1
    slot = json.loads(STATE.read_bytes())["current"]
    compact = ctl("show", LISTENER, "-p", "ActiveState", "--value") == "active"
    enabled = ctl("show", LISTENER, "-p", "UnitFileState", "--value")
    assert not INTENT.exists()
    assert ctl("show", MANAGER, "-p", "ActiveState", "--value") == "active"
    try:
        package.write_text(original.replace(boundary, boundary + ' process.kill(process.pid, "SIGKILL");'))
        result = subprocess.run(["/usr/bin/n624-latex", "server", "updater-bootstrap", "upgrade", version],
                                timeout=600)
        assert result.returncode == -signal.SIGKILL
    finally:
        package.write_text(original)
    check_recovery(slot, compact, enabled)
    print("PASS independent Updater recovery after interrupted publication")


if __name__ == "__main__":
    probe(sys.argv[1])
