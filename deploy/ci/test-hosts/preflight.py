"""Disposable systemd guest probe. Persist /etc/systemd/system and /opt over reboot."""
import fcntl
import importlib.util
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import time


def load(name):
    spec = importlib.util.spec_from_file_location(name, "/usr/local/libexec/" + name + ".py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


if len(sys.argv) == 2 and sys.argv[1] == "serve":
    os.chdir("/opt/latex-renderer/updater/slots/test")
    if os.environ.get("LISTEN_FDS"):
        server = socket.socket(fileno=3)
    else:
        server = socket.socket(socket.AF_UNIX)
        path = Path("/run/latex-renderer/update-manager.sock")
        path.unlink(missing_ok=True)
        server.bind(str(path))
        server.listen()
    while True:
        client, _ = server.accept()
        with client:
            request = client.recv(4096)
            assert b"Authorization: Bearer " + b"a" * 32 in request
            state = json.loads(Path("/var/lib/latex-renderer/update-manager/state.json").read_text())
            state.update(activeOperationId=None, persistenceError=None, updater={
                "status": "ready", "running": {"slotId": "test"}, "pending": False, "selectedSlotId": "test"})
            if Path("/run/pending-controller-state").exists():
                state["persistenceError"] = "Waiting for final state"
            if request.startswith(b"POST /v1/policy "):
                state["policy"]["mode"] = "notify"
                Path("/var/lib/latex-renderer/update-manager/state.json").write_text(json.dumps(state))
                state = state["policy"]
            client.sendall(b"HTTP/1.0 200 OK\r\n\r\n" + json.dumps(state).encode())

assert Path("/run/disposable-preflight-guest").exists()
pf = load("prepare-legacy-upgrade")
rt = load("privileged-runtime")
ctl = lambda *args: subprocess.check_output(["/usr/bin/systemctl", *args], text=True)
timer = pf.TRIGGERS[0]
inactive = pf.TRIGGERS[1]
first = not pf.RECORD.exists()
dependencies = {
    pf.IMAGE: "",
    pf.PREFIX + "internal-api.service": "Requires=" + pf.IMAGE,
    pf.PREFIX + "standalone-gateway.service": "Requires=latex-renderer-internal-api.service",
    pf.PREFIX + "worker.service": "PartOf=" + pf.IMAGE,
    pf.PREFIX + "remote-mcp.service": "BindsTo=" + pf.IMAGE,
}
quota = pf.PREFIX + "output-quota.socket"


class Probe(pf.Preflight):
    def check_runtime(self):
        # This guest simulates publication without a Node.js installation.
        pass

    def stage_verifier(self, stack):
        pass

    def selection(self):
        return {"current": "test"}

    def policy_batch(self, action, files=None):
        assert action in ("commit", "restore")

    def publish(self):
        rt.mutation_permissions()
        for uid, allowed in ((1234, False), (1235, True)):
            for path in (pf.MUTATION, pf.COMPAT):
                result = subprocess.run(["/usr/bin/python3", "-I", "-B", "-S", "-c",
                                         "import sys; open(sys.argv[1])", str(path)],
                                        user=uid, group=1234, extra_groups=[], stderr=subprocess.DEVNULL)
                assert (result.returncode == 0) == allowed
        print("PASS mutation access for the Updater service account", flush=True)

    def drain(self):
        if first:
            self.stop([timer])
            print("PASS partial stop, rebooting with durable fence", flush=True)
            os.sync()
            if sys.argv[1:] == ["pause"]:
                raise SystemExit(0)
            subprocess.run(["/bin/busybox", "reboot", "-f"], check=True)
            sys.exit(1)
        super().drain()


for path, mode in ((pf.MUTATION.parent, 0o750), (pf.COMPAT.parent, 0o1770)):
    path.mkdir(exist_ok=True)
    os.chown(path, 0, 1234)
    path.chmod(mode)
pf.MUTATION.touch()
os.chown(pf.MUTATION, 0, 1234)
pf.MUTATION.chmod(0o440)
pf.COMPAT.touch()
subprocess.run(["/bin/mount", "--bind", pf.MUTATION, pf.COMPAT], check=True)
state = Path("/var/lib/latex-renderer/update-manager")
pf.SOURCE = Path("/usr/local/libexec")
if sys.argv[1:] == ["completed"]:
    assert json.loads(pf.RECORD.read_bytes())["phase"] == "complete"
    assert not list(pf.SYSTEM.glob("*/90-update-preflight.conf"))
    assert json.loads((state / "state.json").read_bytes())["policy"]["mode"] == "notify"
    ctl("start", pf.MANAGER)
    probe = Probe(rt)
    probe.record = json.loads(pf.RECORD.read_bytes())
    probe.wait_controller()
    print("PASS controller startup after completed preflight")
    sys.exit(0)
state.mkdir(parents=True, exist_ok=True)
os.chown(state, 1235, 1234)
if not (state / "state.json").exists():
    (state / "state.json").write_text(json.dumps({"version": 1, "policy": {"mode": "automatic", "channel": "stable"},
                                                 "lastError": None, "preserved": 4}))
    os.chown(state / "state.json", 1235, 1234)
secret = Path("/etc/latex-renderer/secrets/update-manager-token")
secret.parent.mkdir(parents=True, exist_ok=True)
secret.write_text("a" * 32)
(pf.SOURCE / "preflight.json").write_text('{"version":"test"}')
rt.check_recovery_release = lambda root: None
if first:
    pf.POLICY.mkdir(parents=True)
    pf.HELPER.parent.mkdir()
    (pf.APP / "updater/slots/test").mkdir(parents=True)
    release = pf.APP / "releases/test"
    release.mkdir(parents=True, exist_ok=True)
    (release / ".latex-renderer-release.json").write_text('{"version":"1.7.4"}')
    (pf.APP / "current").symlink_to(release)
    (pf.SYSTEM / pf.MANAGER).write_text("""[Service]
User=latex-renderer-update
Group=latex-renderer
ExecStart=/usr/bin/python3 -I -B -S /test.py serve
""")
    (pf.SYSTEM / pf.LISTENER).write_text("""[Socket]
ListenStream=/run/latex-renderer/update-manager.sock
SocketUser=latex-renderer-update
""")
    for name in (timer, inactive):
        (pf.SYSTEM / name).write_text("""[Timer]
OnCalendar=daily
Persistent=yes
[Install]
WantedBy=timers.target
""")
        (pf.SYSTEM / name.replace(".timer", ".service")).write_text("[Service]\nExecStart=/bin/sleep 120\n")
    for name, edge in dependencies.items():
        (pf.SYSTEM / name).write_text(f"[Unit]\n{edge}\n[Service]\nExecStart=/bin/sleep 600\n")
    (pf.SYSTEM / quota).write_text("[Unit]\nPartOf=latex-renderer-worker.service\n"
                                   "[Socket]\nListenStream=/run/quota.sock\nAccept=yes\n")
    (pf.SYSTEM / "latex-renderer-output-quota@.service").write_text(
        "[Unit]\nPartOf=latex-renderer-output-quota.socket\n[Service]\nExecStart=/bin/sleep 5\n")
    ctl("daemon-reload")
    ctl("start", *dependencies, quota)
    ctl("enable", inactive)
    ctl("start", timer, pf.LISTENER)

    def expect_busy(reason):
        try:
            Probe(rt).execute()
            raise AssertionError("Expected contention")
        except pf.Busy as error:
            assert reason in str(error), error
            assert not pf.RECORD.exists()
            assert not list(pf.SYSTEM.glob("*/90-update-preflight.conf"))
            assert json.loads((state / "state.json").read_text())["policy"]["mode"] == "automatic"
            current = Probe(rt).units()
            assert all(current[unit]["active"] for unit in (timer, pf.LISTENER))

    with pf.MUTATION.open() as held:
        fcntl.flock(held, fcntl.LOCK_EX)
        expect_busy("Host operation in progress")
    print("PASS mutation contention", flush=True)
    pf.HELPER.touch(mode=0o600)
    with pf.HELPER.open() as held:
        fcntl.flock(held, fcntl.LOCK_EX)
        expect_busy("Host operation in progress")
    print("PASS helper contention", flush=True)
    refresh = timer.replace(".timer", ".service")
    ctl("start", refresh)
    expect_busy("Wait for refresh")
    ctl("stop", refresh)
    print("PASS active refresh", flush=True)
    pending = Path("/run/pending-controller-state")
    pending.touch()
    ctl("start", pf.MANAGER)
    expect_busy("Wait for a ready, idle controller")
    assert Probe(rt).units()[pf.MANAGER]["active"]
    pending.unlink()
    ctl("stop", pf.MANAGER)
    print("PASS pending controller state", flush=True)
else:
    ctl("start", timer, pf.LISTENER)
    assert not Probe(rt).units()[timer]["active"]
    print("PASS reboot fence", flush=True)
Probe(rt).execute()
units = Probe(rt).units()
assert all(units[name]["active"] for name in (*dependencies, quota))
print("PASS worker, quota socket, gateway and API restoration", flush=True)
assert units[timer]["active"] and not units[inactive]["active"] and units[inactive]["enabled"] == "enabled"
assert units[pf.LISTENER]["active"]
assert json.loads((state / "state.json").read_text())["preserved"] == 4
print("PASS socket and persistent timer restoration", flush=True)
ctl("stop", pf.LISTENER, pf.MANAGER)
ctl("start", pf.MANAGER)
time.sleep(2)
Probe(rt).execute()
units = Probe(rt).units()
assert not units[pf.LISTENER]["active"] and units[pf.MANAGER]["active"]
print("PASS classic service and inactive socket restoration", flush=True)
