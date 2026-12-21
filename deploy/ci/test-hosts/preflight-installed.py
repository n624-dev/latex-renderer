"""Disposable Debian 13 guest with the stage-preflight.sh overlay.

Run /test.py as root at both boots with /run/disposable-preflight-guest.
Use latex-renderer uid/gid 1234, latex-renderer-update uid 1235 and
latex-renderer-backup gid 1236. Only /opt needs to persist.
"""
import fcntl
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import time


def load(name):
    spec = importlib.util.spec_from_file_location(name, "/usr/local/libexec/" + name + ".py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def ctl(*args):
    return subprocess.check_output(["/usr/bin/systemctl", *args], timeout=100, text=True).strip()


assert Path("/run/disposable-preflight-guest").exists()
pf = load("prepare-legacy-upgrade")
rt = load("privileged-runtime")
state = Path("/var/lib/latex-renderer/update-manager")
state.mkdir(parents=True)
os.chown(state, 1235, 1234)
secret = Path("/etc/latex-renderer/secrets/update-manager-token")
secret.parent.mkdir(parents=True)
secret.write_text("a" * 32)
(secret.parent / "backup-age-identity").write_bytes(Path("/keys/age-identity").read_bytes())
(secret.parent.parent / "renderer.env").write_text("UPDATE_DEPLOY_USER=deploy\n")
(secret.parent.parent / "backup.env").write_text("BACKUP_DIRECTORY=/backups\n")
pf.SOURCE = pf.LIB
recovery = pf.RECOVERY[0]
boot = pf.PREFIX + "host-mutation.service"
backup = pf.PREFIX + "backup-verify.service"
auth = pf.RECOVERY[1]
if not pf.POLICY.exists():
    shutil.copytree("/seed", pf.APP / "updater")
    pf.POLICY.mkdir()
    (pf.POLICY / "ready").write_text("1\n")
    for name in ("mutation-lock.mjs", "host-mutation-boot.mjs"):
        shutil.copy(pf.LIB / name, pf.POLICY)
    (pf.APP / "generation-locks").mkdir()
    pf.HELPER.parent.mkdir()
    pf.HELPER.touch()
    os.chown(pf.HELPER, 0, 1234)
    pf.HELPER.chmod(0o660)
    runtime = pf.APP / "host-runtime/node-24.20.0-corepack-0.34.6/bin"
    runtime.mkdir(parents=True)
    shutil.copy("/usr/bin/node", runtime / "node")
    for name in ("confirmed", "active"):
        (runtime.parent.parent / name).symlink_to(runtime.parent.name)
    shutil.copytree("/legacy", pf.APP / "releases/legacy")
    (pf.APP / "current").symlink_to("releases/legacy")
    stage = pf.APP / "legacy-tools/stage"
    stage.mkdir(parents=True)
    shutil.copy("/usr/bin/node", stage / "node")
    for name in ("corepack", "gh"):
        tool = stage / name
        tool.write_text('#!/bin/sh\n[ "$1" = attestation ] && [ "$2" = verify ] && [ -s "$3" ] && [ -s "$5" ]\n')
        tool.chmod(0o755)
    stage.rename(stage.parent / pf.digest(pf.encode({f.name: pf.digest(f.read_bytes()) for f in stage.iterdir()})))
    os.sync()
    print("PASS prepared reboot provisioning", flush=True)
    subprocess.run(["/bin/busybox", "reboot", "-f"], check=True)
    raise SystemExit(1)

tools, = (pf.APP / "legacy-tools").iterdir()
assert not pf.MUTATION.exists()
for unit in (pf.MANAGER, pf.LISTENER, recovery, backup):
    shutil.copy(Path("/tagged") / unit, pf.SYSTEM)
(pf.SYSTEM / auth).write_text("[Service]\nType=oneshot\nRemainAfterExit=yes\nExecStart=/bin/sleep 0\n")
for path in Path("/overrides").rglob("*"):
    if path.is_file() and not path.name.startswith("."):
        target = pf.SYSTEM / path.relative_to("/overrides")
        if target.parent.name.startswith(auth):
            continue
        target.parent.mkdir(exist_ok=True)
        target.write_text(path.read_text().replace("@TOOLS@", str(tools)))
for unit in (pf.MANAGER, boot, recovery, backup):
    directory = pf.SYSTEM / (unit + ".d")
    directory.mkdir(exist_ok=True)
    (directory / "debug.conf").write_text("[Service]\nStandardOutput=append:/probe.log\nStandardError=inherit\n")
Path("/usr/local/bin/gh").write_text("#!/bin/sh\nexit 1\n")
Path("/usr/local/bin/gh").chmod(0o755)
(pf.SOURCE / "preflight.json").write_text('{"version":"test"}')
statefile = state / "state.json"
statefile.write_text(json.dumps(dict(version=1, policy=dict(channel="stable", mode="automatic"),
                                     lastError=None, lastOperationId=None)))
os.chown(statefile, 1235, 1234)
slot = json.loads((pf.APP / "updater/state.json").read_text())["current"]
ctl("daemon-reload")
ctl("start", boot)
assert pf.MUTATION.samefile(pf.COMPAT)
for uid, allowed in ((1234, False), (1235, True)):
    for path in (pf.MUTATION, pf.COMPAT):
        result = subprocess.run(["/usr/bin/python3", "-I", "-B", "-S", "-c", "import sys; open(sys.argv[1])", str(path)],
                                user=uid, group=1234, extra_groups=[], stderr=subprocess.DEVNULL)
        assert (result.returncode == 0) == allowed
print("PASS boot provisioning and ACL", flush=True)
probe = pf.Preflight(rt)
guard = ["/usr/bin/python3", "-I", "-B", "-S", str(pf.LIB / "privileged-runtime.py")]
for path, command in ((pf.MUTATION, "updater-activation-step"), (pf.HELPER, "updater-helper")):
    with path.open() as held:
        fcntl.flock(held, fcntl.LOCK_EX)
        assert subprocess.run([*guard, command], timeout=10).returncode == 75
with rt.GenerationPins() as pins:
    entry = rt.selected_slot(pins)
    lock = Path(os.readlink("/proc/self/fd/" + str(pins.locks[entry.root])))
with lock.open() as held:
    fcntl.flock(held, fcntl.LOCK_EX)
    assert subprocess.run([*guard, "recovery-point", "status"], timeout=30).returncode == 75
assert pf.HELPER.stat().st_mode & 0o777 == 0o600
print("PASS independent mutation, helper and slot contention", flush=True)
with pf.MUTATION.open() as held:
    fcntl.flock(held, fcntl.LOCK_EX)
    for mode in ("socket", "classic"):
        if mode == "socket":
            ctl("start", pf.LISTENER)
        ctl("start", pf.MANAGER)
        assert ctl("is-active", recovery) == "active"
        assert "updater-recover" in ctl("show", recovery, "-p", "ExecStart")
        assert "updater-controller" in ctl("show", pf.MANAGER, "-p", "ExecStart")
        assert int(ctl("show", pf.MANAGER, "-p", "NFileDescriptorStore", "--value")) >= 2
        pid = probe.units([pf.MANAGER])[pf.MANAGER]["pid"]
        for attempt in range(25):
            try:
                probe.query(slot, pid)
                break
            except (ConnectionError, FileNotFoundError):
                time.sleep(1)
        else:
            raise RuntimeError("Controller did not respond")
        probe.record = {"slot": {"current": slot}, "phase": "started"}
        probe.close_admission()
        assert probe.query(slot, pid, True)["mode"] == "notify"
        print("PASS guarded v1.7.4", mode, "recovery, descriptor store and notify", flush=True)
        ctl("stop", pf.LISTENER, pf.MANAGER)
advisory = pf.SYSTEM / "advisory.service"
advisory.write_text(f"""[Service]
Type=oneshot
BindReadOnlyPaths={tools}:/usr/local/bin
ExecStart=/usr/local/bin/node /legacy/advisory.mjs
""")
ctl("daemon-reload")
ctl("start", advisory.name)
print("PASS tagged advisory verification with local verifier fixture", flush=True)
ctl("start", backup)
print("PASS tagged encrypted backup verification", flush=True)
