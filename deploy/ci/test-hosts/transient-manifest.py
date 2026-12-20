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
    subprocess.run(["/usr/bin/systemctl", "kill", "--signal=KILL", unit.replace("lr-build-", "lr-pins-") + ".service"],
                   check=True)
    assert select.select([worker], [], [], 5)[0], "Build survived holder death"
    os.close(worker)
with runtime.generation_lock(str(generation)) as lock:
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
print("Verified holder-first build termination under systemd.")
