"""Exercise the installed recovery preload on the systemd test host."""
import importlib.util
import json
from pathlib import Path
import subprocess

guard = Path("/usr/local/lib/privileged-runtime.py")
spec = importlib.util.spec_from_file_location("runtime", guard)
runtime = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runtime)
assert Path("/proc/1/comm").read_text().strip() == "systemd"
node = "/usr/local/lib/stage0-node"
release = Path(runtime.APP, "releases", "stage0")
release.mkdir(parents=True)
entry = release / "probe.mjs"
entry.write_text("""
import assert from 'node:assert/strict';
assert.equal(typeof globalThis[Symbol.for('latex-renderer.runRecovery')], 'function');
assert.equal(process.execPath, '/usr/local/lib/stage0-node');
assert.equal(process.getuid(), 0);
const {checked} = await import('./child.mjs');
console.log(checked);
""")
(release / "child.mjs").write_text("export const checked = 'verified transient import';")
tree = runtime.check_code_tree(str(release), release=True)
records = runtime.module_manifest([tree])
with (runtime.open_sealed(node, executable=True) as (_, fd),
      runtime.generation_lock(str(release)),
      runtime.snapshot_option([tree], guarded_node=(node, fd, str(entry)), environment={}) as preload):
    def transient():
        return subprocess.run([
            "/usr/bin/systemd-run", "--pipe", "--wait", "--collect", "--quiet", "--service-type=exec",
            "--property=ProtectSystem=strict", "--property=PrivateTmp=yes",
            "/usr/bin/env", "-i", "PATH=" + runtime.SYSTEM_PATH, "LANG=C.UTF-8",
            "NODE_USE_SYSTEM_CA=1", node, preload[0] + "#recovery", str(entry),
        ], text=True, input=json.dumps(records), capture_output=True, timeout=20)

    good = transient()
    assert good.returncode == 0 and good.stdout.strip() == "verified transient import", good.stderr[-500:]
    records[0][1] = "0" * 64
    bad = transient()
    assert bad.returncode != 0 and "Verified module changed" in bad.stderr, bad.stderr[-500:]
print("Verified recovery manifest and imports through systemd-run --pipe.")

# Each systemd phase starts its own isolated guard with the confirmed tools.
version = subprocess.check_output([node, "--version"], text=True).strip().removeprefix("v")
generation = Path(runtime.APP, "host-runtime", f"node-{version}-corepack-0.34.6")
(generation / "bin").mkdir(parents=True)
subprocess.run(["/usr/bin/install", "-m755", node, generation / "bin/node"], check=True)
(generation.parent / "confirmed").symlink_to(generation.name)
policy = Path(runtime.APP, "updater/host-mutation-v1")
policy.mkdir(parents=True)
(policy / "host-mutation-boot.mjs").write_text("""
import { appendFileSync } from 'node:fs';
appendFileSync('/run/stage0-generations', process.execPath + '\\n');
""")
# Switch the trial selector between phases. All three recovery launches
# must still use confirmed, even after an interrupted trial activation.
trial = generation.with_name(f"node-{version}-corepack-0.34.7")
(trial / "bin").mkdir(parents=True)
(trial / "bin/node").hardlink_to(generation / "bin/node")
active = generation.parent / "active"
active.symlink_to(generation.name)
command = f"/usr/bin/python3 -I -B -S {guard} host-boot provision"
Path("/run/systemd/system/stage0-generations.service").write_text(
    f"[Service]\nType=oneshot\nExecStartPre={command}\n"
    f"ExecStartPre=/usr/bin/ln -sfn {trial.name} {active}\nExecStart={command}\nExecStartPost={command}\n")
subprocess.run(["/usr/bin/systemctl", "daemon-reload"], check=True)
subprocess.run(["/usr/bin/systemctl", "start", "stage0-generations"], check=True)
assert active.resolve() == trial
assert Path("/run/stage0-generations").read_text().splitlines() == [str(generation / "bin/node")] * 3
print("Verified the selected generation in all three service commands.")

# Kill the waiting guard first, then the separate root holder. The real
# manager must stop even a DynamicUser worker which ignores SIGTERM.
import fcntl
import os
import select
import signal

runtime.LIBEXEC = str(guard.parent)
unit = "lr-build-" + "a" * 22
reader, writer = os.pipe()
waiter = os.fork()
if not waiter:
    os.close(reader)
    os.dup2(writer, 1)
    os.close(writer)
    with runtime.GenerationPins() as pins:
        pins.pin(str(generation))
        status = runtime.run_build(pins, unit, [
            "/usr/bin/systemd-run", "--quiet", "--wait", "--pipe", "--collect", "--service-type=exec",
            runtime.BUILD_UNSET, "--unit=" + unit, "--property=DynamicUser=yes", "--property=KillMode=control-group",
            "--property=RuntimeMaxSec=30s",
        ], ["/usr/bin/python3", "-I", "-B", "-S", "-c", """
import os, signal
assert os.getuid() != 0
signal.signal(signal.SIGTERM, signal.SIG_IGN)
print(os.getpid(), flush=True)
signal.pause()
"""])
    os._exit(status)
os.close(writer)
with os.fdopen(reader) as output:
    assert select.select([output], [], [], 15)[0], "Build did not start"
    worker = os.pidfd_open(int(output.readline()))
    os.kill(waiter, signal.SIGKILL)
    os.waitpid(waiter, 0)
    with runtime.generation_lock(str(generation)) as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            pass
        else:
            raise AssertionError("Lost build lock with waiter")
    assert not select.select([worker], [], [], 0)[0]
    # Contend continuously, including the manager's BindsTo transition.
    # pidfds become readable after the kernel closes a task's own fds.
    import time
    with runtime.generation_lock(str(generation)) as lock:
        kill = subprocess.Popen(["/usr/bin/systemctl", "kill", "--signal=KILL",
                                 unit.replace("lr-build-", "lr-pins-") + ".service"])
        deadline = time.monotonic() + 10
        while not select.select([worker], [], [], 0)[0]:
            assert time.monotonic() < deadline, "Build survived holder death"
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                continue
            assert select.select([worker], [], [], 0)[0], "Unpinned live build during stop"
        assert kill.wait(timeout=10) == 0
    os.close(worker)
with runtime.generation_lock(str(generation)) as lock:
    deadline = time.monotonic() + 10
    while True:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            break
        except BlockingIOError:
            assert time.monotonic() < deadline
            time.sleep(0.05)
print("Verified continuous lock contention through build termination under systemd.")

# Use the actual pre-start store and controller handoff with a long-running
# stand-in for the application. Systemd must keep the lock by itself.
probe = Path("/usr/local/lib/stage0-controller.py")
probe.write_text(f"""
import os, runpy, socket
from pathlib import Path
ns = runpy.run_path('{guard}')
def child(pid):
    return int(Path(f'/proc/{{pid}}/task/{{pid}}/children').read_text())
with ns['GenerationPins']() as pins:
    pins.pin('{generation}')
    ns['retain_controller'](pins)
    assert os.environ["LISTEN_PID"] == str(os.getpid())
    assert os.environ["LISTEN_FDNAMES"] == "http" and os.environ["LISTEN_FDS"] == "1"
    with socket.fromfd(3, socket.AF_UNIX, socket.SOCK_STREAM) as listener:
        listener.setblocking(False)
        try:
            listener.accept()[0].close()
        except BlockingIOError:
            pass
    parent = child(os.getpid())
    Path('/run/stage0-holders').write_text(f'{{os.getpid()}} {{parent}} {{child(parent)}}')
    os.setgroups([])
    os.setgid(65534)
    os.setuid(65534)
    os.execv('/usr/bin/sleep', ['sleep', '120'])
""")
service = "stage0-controller.service"
Path("/run/systemd/system", service).write_text(
    "[Service]\nNotifyAccess=exec\nFileDescriptorStoreMax=4\nInaccessiblePaths=-/run/systemd/notify\n"
    f"ExecStartPre=+/usr/bin/python3 -I -B -S {guard} build-store {generation}\n"
    f"ExecStart=!/usr/bin/python3 -I -B -S {probe}\nRestart=on-failure\nRestartSec=1\n")
listener = "stage0-controller.socket"
Path("/run/systemd/system", listener).write_text(
    "[Socket]\nListenStream=/run/stage0.sock\nFileDescriptorName=http\n")


def ctl(*args):
    subprocess.run(["/usr/bin/systemctl", *args], check=True, timeout=30)

ctl("daemon-reload")
ctl("start", listener)


def activate():
    import socket
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
        client.connect("/run/stage0.sock")


def running(previous=None):
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        try:
            pid, parent, peer = map(int, Path("/run/stage0-holders").read_text().split())
            if pid != previous and Path(f"/proc/{pid}/comm").read_text().strip() == "sleep":
                return pid, parent, peer
        except (FileNotFoundError, ValueError):
            pass
        time.sleep(0.1)
    raise AssertionError("Controller failed to start")

activate()
pid, parent, peer = running()
os.kill(parent, signal.SIGKILL)
pid, parent, peer = running(pid)
for victim in (parent, peer):
    os.kill(victim, signal.SIGSTOP)
for victim in (parent, peer):
    os.kill(victim, signal.SIGKILL)
time.sleep(0.3)
assert Path(f"/proc/{pid}/comm").read_text().strip() == "sleep"
with runtime.generation_lock(str(generation)) as lock:
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        pass
    else:
        raise AssertionError("Simultaneous holder loss released a live controller generation")
    ctl("stop", service)
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
activate()
running(pid)
ctl("stop", listener, service)
print("Verified controller restart, simultaneous holder loss, socket reactivation and stop under systemd.")
# The direct deployment path passes private settings through the pipe.
with runtime.GenerationPins() as pins:
    pins.pin(str(generation), str(release))
    account_command = runtime.pinned_unit(pins, [
        "/usr/bin/systemd-run", "--quiet", "--wait", "--pipe", "--collect", "--same-dir",
        "--service-type=exec", runtime.BUILD_UNSET, "--property=KillMode=control-group",
    ], ["/usr/sbin/runuser", "-u", "latex-renderer", "--", "/usr/bin/python3", "-I", "-B", "-S", "-c", """
import os
assert os.getuid() and os.environ['DEPLOY_FIXTURE'].split() == ['passed', 'privately']
for name in os.listdir('/proc/self/fd'):
    try:
        assert 'generation-locks' not in os.readlink('/proc/self/fd/' + name)
    except FileNotFoundError:
        pass
print('deployment ready')
"""])
    assert 'passed privately' not in str(account_command)
    result = subprocess.run(account_command, text=True, input=json.dumps(runtime.clean_environment() | {
        'DEPLOY_FIXTURE': 'passed privately',
    }), stdout=subprocess.PIPE, check=True)
    assert result.stdout.strip() == "deployment ready"
print("Verified the deployment account handoff under systemd.")

# Interrupt the waiting guard while its deployment account is still running.
# A dead systemd-run client alone would leave the command alive in its unit.
reader, writer = os.pipe()
waiter = os.fork()
if not waiter:
    os.close(reader)
    with runtime.GenerationPins() as pins:
        pins.pin(str(generation), str(release))
        runtime.run_deployment_unit(pins, [
            "/usr/sbin/runuser", "-u", "latex-renderer", "--", "/usr/bin/python3", "-I", "-B", "-S", "-c",
            "import os, time; assert os.getuid(); print(os.getpid(), flush=True); time.sleep(60)",
        ], runtime.clean_environment(), writer)
    os._exit(0)
os.close(writer)
with os.fdopen(reader) as output:
    try:
        assert select.select([output], [], [], 15)[0], "Deployment did not start"
        pid = int(output.readline())
        worker = os.pidfd_open(pid)
        group = Path(f"/proc/{pid}/cgroup").read_text()
        unit = next(line.rsplit("/", 1)[-1] for line in group.splitlines() if "/lr-deploy-" in line)
        assert unit.endswith(".service")
    finally:
        os.kill(waiter, signal.SIGTERM)
        _, status = os.waitpid(waiter, 0)
    assert os.waitstatus_to_exitcode(status) == 128 + signal.SIGTERM
    assert select.select([worker], [], [], 0)[0], "Deployment survived guard termination"
    os.close(worker)
    assert runtime.build_state(unit.removesuffix(".service")) in ("inactive", "failed", "collected")
print("Verified interrupted deployment stops its transient unit before guard exit.")
