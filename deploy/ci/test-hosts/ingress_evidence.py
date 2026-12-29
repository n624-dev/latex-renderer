"""Disposable installed-transition guest only. No production dispatch."""
from contextlib import ExitStack
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shlex
import stat
import subprocess
import sys
import time
from platform import freedesktop_os_release

HERE = "/usr/local/lib/ingress_evidence.py"
GUARD = "/usr/local/libexec/privileged-runtime.py"
HELPER = "/usr/local/libexec/latex-renderer-update-helper"
AUTH = "latex-renderer-authentication-recovery.service"
ONLINE = "latex-renderer-ingress-completion.service"
TIMER = "latex-renderer-ingress-completion.timer"
CURRENT = "/opt/latex-renderer/current"
SETTINGS = "/etc/latex-renderer/"
JOURNAL = SETTINGS + "installation-transaction/ingress-reload.json"
EVIDENCE = Path("/var/lib/transition.jsonl")
SOURCE = Path("/home/runner/work/transition/deploy/scripts")
PYTHON = ["/usr/bin/python3", "-I", "-B", "-S"]
ACCESS = "/usr/local/lib/ingress-access.mjs"
GUARDS = ("refresh-host-runtime.mjs", "server-install-files.mjs", "server-install-store.mjs",
          "release-retention.mjs", "host-mutation-policy.mjs", "inherited-mutation-lock.mjs",
          "mutation-lock.mjs", "host-runtime-generation.mjs", "host-mutation-boot.mjs",
          "ingress-reload-entry.mjs", "ingress-reload.mjs", "ingress-reload-store.mjs")


def require(condition):
    if not condition:
        raise ValueError("Missing restricted ingress evidence")


def runtime():
    require(os.geteuid() == 0 and __file__ == HERE and Path("/proc/1/comm").read_text() == "systemd\n")
    require(Path("/.dockerenv").is_file())
    marker = Path("/etc/latex-renderer-ci-host.json")
    info = marker.lstat()
    require(stat.S_ISREG(info.st_mode) and not info.st_uid and not info.st_mode & 0o077)
    require(json.loads(marker.read_text())["bootId"] == Path("/proc/sys/kernel/random/boot_id").read_text().strip())
    spec = importlib.util.spec_from_file_location("runtime", GUARD)
    guard = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(guard)
    return guard


def run(*args):
    return subprocess.run(args, check=True, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, timeout=120, text=True).stdout.strip()


def show(unit, name):
    return run("/usr/bin/systemctl", "show", "--property=" + name, "--value", unit)


def record(phase, **fields):
    boot = show("stage0-record.service", "InvocationID")
    require(re.fullmatch("[0-9a-f]{32}", boot))
    with EVIDENCE.open("a") as output:
        output.write(json.dumps(dict(phase=phase, boot=boot, **fields), separators=(",", ":")) + "\n")


def compatible(tree, expected):
    return all(tree.digests.get(tree.root + "/deploy/scripts/" + name) == expected[name] for name in GUARDS)


def check_controller():
    unit = "latex-renderer-update-manager.service"
    require(show(unit, "User") == "latex-renderer-update" and show(unit, "ProtectSystem") == "strict")
    writes = set(show(unit, "ReadWritePaths").split())
    required = {"/run/latex-renderer", "/var/lib/latex-renderer/update-manager"}
    require(required <= writes <= required | {"/opt/latex-renderer/generation-locks"})


def helper_command(text, unset):
    # Reuse the complete argv from the byte-checked, installed launcher. Never
    # source a shell or accept an added option, executable or trailing argument.
    command = shlex.split(text.split("\nexec ", 1)[1].replace("\\\n", ""))
    require(command[:8] == ["/usr/bin/systemd-run", "--pipe", "--wait", "--collect", "--quiet",
                            "--service-type=exec", "--property=KillMode=control-group", "--property=RuntimeMaxSec=2h"])
    require(command[8] == "--property=TimeoutStopSec=1min")
    require(command[9] == unset)
    require(command[10:] == [*PYTHON, GUARD, "updater-helper"])
    return [*command[:10], *PYTHON, "-c", f"import runpy; runpy.run_path('{HERE}')['helper']()"]


def applied_generations(guard):
    applied = json.loads(EVIDENCE.read_text().splitlines()[-1])
    require(applied["phase"] == "applied")
    baseline = applied["baseline"]
    require(re.fullmatch("v1[.]7[.][48]", baseline["tag"]) and re.fullmatch("[a-f0-9]{40}", baseline["commit"]))
    return applied, guard.APP + "/releases/" + baseline["tag"] + "-" + baseline["commit"][:12]


def helper():
    guard = runtime()
    with ExitStack() as stack:
        locks = guard.admission_locks(stack, ["updater-helper"])
        require(len(locks) == 2)
        pins = stack.enter_context(guard.GenerationPins())
        pins.admission = locks
        with guard.open_sealed(CURRENT, stat.S_ISDIR, links=guard.release_links()) as (release, _):
            applied, rollback = applied_generations(guard)
            slot = guard.selected_slot(pins)
            require(os.path.basename(slot.root) == applied["slot"] and release != rollback)
            require(release.endswith("-" + applied["commit"][:12]))
            pins.pin(release, rollback)
            previous = guard.check_code_tree(rollback, release=True)
            version = os.path.basename(release).removeprefix("v").rsplit("-", 1)[0]
            pair = guard._update_pair()
            require(isinstance(pair, tuple))
            # Only rehearse refusal. Retain the historical files and never
            # substitute a qualified host or override the installation veto.
            require(guard._apply_update_ingress(pins, previous, version, pair, slot) == "rollback-incompatible")
            require(guard._update_pair() == pair)
            guard.require_updater_journals_idle()
            # The fixture already installed the current managed pair. Exercise
            # the real nested provider and both snapshots on its no-op path.
            guard._run_nested_ingress(pins, guard.IngressOperation.APPLY, release)
            guard.require_updater_journals_idle()
            node, _ = guard.active_node(pins)
        # Separate permission probe below takes the same lock afresh.
    run(node, "--input-type=module", "-e", f"import {{helperAccess}} from '{ACCESS}'; await helperAccess()")


def observer_profile(contents, profile=AUTH):
    # Passive diagnostics only. The actual timer must independently run the
    # unmodified installed service on the next boot.
    service = False
    lines = []
    action = ["ingress-post-start"] if profile == ONLINE else ["host-boot", "auth"]
    start = "ExecStart=" + " ".join([*PYTHON, GUARD, *action])
    for line in contents.splitlines():
        if line.startswith("["):
            service = line == "[Service]"
        if service:
            require(not line.lstrip().startswith("Exec") or line in ("ExecStart=", start))
            lines.append(line)
    require("ProtectSystem=strict" in lines and "NoNewPrivileges=true" in lines)
    require([line for line in lines if line.startswith("ExecStart=")][-1:] == [start])
    return lines


def sandbox(command, profile=AUTH):
    lines = observer_profile(run("/usr/bin/systemctl", "cat", profile), profile)
    name = "stage0-ingress-check.service"
    with Path("/run/systemd/system", name).open("x") as unit:
        unit.write("\n".join([*lines, "[Service]", "ExecStart=", "ExecStart=" + command,
                              "RemainAfterExit=yes", "StandardOutput=null", "StandardError=null", ""]))
    run("/usr/bin/systemctl", "daemon-reload")
    run("/usr/bin/systemctl", "start", name)
    for key in ("User", "Group", "ProtectSystem", "ProtectHome", "ReadWritePaths", "PrivateNetwork",
                "PrivateTmp", "ProtectProc", "ProcSubset", "CapabilityBoundingSet", "NoNewPrivileges"):
        value = show(name, key)
        require(value and value == show(profile, key))
    require(show(name, "Result") == "success" and show(name, "ActiveState") == "active")


def installed_profile(guard):
    root = "/etc/systemd/system/"
    for unit in (TIMER, ONLINE):
        path = root + unit
        require(show(unit, "FragmentPath") == path and not show(unit, "DropInPaths"))
        require(show(unit, "NeedDaemonReload") == "no" and show(unit, "LoadState") == "loaded")
        require(show(unit, "RefuseManualStart") == "yes")
        with guard.open_sealed(path) as (_, fd):
            require(guard.sha256(fd) == hashlib.sha256((SOURCE.parent / "systemd" / unit).read_bytes()).hexdigest())
    require(os.readlink(root + "timers.target.wants/" + TIMER) == "../" + TIMER)
    for unit in (TIMER, ONLINE):
        for key in ("Requires", "Wants", "Before"):
            edges = set(show(unit, key).split())
            if unit == TIMER and key == "Before":
                edges.discard(ONLINE)  # implicit timer ordering
            require(not any(edge.startswith("latex-renderer-") or edge == "multi-user.target" for edge in edges))
    require(show(ONLINE, "User") == "root" and show(ONLINE, "Group") == "latex-renderer")
    require(show(ONLINE, "ProtectSystem") == "strict" and show(ONLINE, "NoNewPrivileges") == "yes")
    require(show(ONLINE, "ReadWritePaths").removeprefix("-") == SETTINGS + "installation-transaction")


def scheduled_refusal(guard):
    # OnBootSec is relative to PID 1 startup in the guest. The timer can
    # enqueue the job before multi-user.target, but ExecStart must wait.
    deadline = time.monotonic() + 145
    while (show(ONLINE, "ActiveState") != "failed" or
           show(TIMER, "SubState") == "running"):
        require(time.monotonic() < deadline)
        time.sleep(1)
    installed_profile(guard)
    require(show(TIMER, "ActiveState") == "active" and show(TIMER, "SubState") == "elapsed")
    require(show(TIMER, "Triggers") == ONLINE and show(ONLINE, "TriggeredBy") == TIMER)
    require({"multi-user.target", AUTH} <= set(show(ONLINE, "After").split()))
    trigger = int(show(TIMER, "LastTriggerUSecMonotonic"))
    ready = int(show("multi-user.target", "ActiveEnterTimestampMonotonic"))
    start = int(show(ONLINE, "ExecMainStartTimestampMonotonic"))
    require(0 < trigger <= start and 0 < ready <= start)
    require(show(ONLINE, "Result") == "exit-code" and show(ONLINE, "ExecMainStatus") == str(os.EX_CONFIG))
    return dict(timer=TIMER, service=ONLINE, afterTarget=True, status=os.EX_CONFIG)


def access(guard, rollback):
    check_controller()
    applied, expected_rollback = applied_generations(guard)
    require(rollback == expected_rollback)
    with ExitStack() as stack:
        require(len(guard.admission_locks(stack, ["updater-helper"])) == 2)
        pins = stack.enter_context(guard.GenerationPins())
        release, _ = stack.enter_context(guard.open_sealed(CURRENT, stat.S_ISDIR, links=guard.release_links()))
        require(release.endswith("-" + applied["commit"][:12]) and release != rollback)
        require(os.path.basename(guard.selected_slot(pins).root) == applied["slot"])
        pins.pin(release, rollback)
        selected, legacy = guard.check_recovery_release(release)
        expected = {name: hashlib.sha256((SOURCE / name).read_bytes()).hexdigest() for name in GUARDS}
        require(not legacy and compatible(selected, expected))
        previous = guard.check_code_tree(rollback, release=True)
        rollback_ok = compatible(previous, expected)
        require(guard._UPDATE_GUARDS == GUARDS and not rollback_ok)
        for path, name in ((GUARD, "privileged-runtime.py"), (HELPER, "update-manager-helper-launcher.sh")):
            with guard.open_sealed(path, executable=True) as (_, fd):
                require(guard.sha256(fd) == hashlib.sha256((SOURCE / name).read_bytes()).hexdigest())
        command = helper_command((SOURCE / "update-manager-helper-launcher.sh").read_text(), guard.BUILD_UNSET)
        selected.revalidate()
        previous.revalidate()
        require(guard.independent_runtime())
        node, _ = guard.active_node(pins)
    Path("/run/transition-stage").write_text("ingress-helper")
    run(*command)
    record("ingress-helper", image=freedesktop_os_release()["ID"], selected=True, rollback=rollback_ok,
           controller="strict", runtime="registered", updateRefusal="rollback-incompatible",
           candidate=True, proc=True, cgroup=True)
    Path("/run/transition-stage").write_text("ingress-observer")
    installed_profile(guard)
    sandbox(f"""{node} --input-type=module -e "import {{onlineAccess}} from '{ACCESS}'; await onlineAccess()" """,
            ONLINE)
    record("ingress-observer", profile="completion-copy", proc=True, cgroup=True)


def verify_seal(guard, lock, journal, expired):
    # Use the actual owner binding and store decoder. The same persistent
    # record must validate before restart and fail validation afterwards.
    with guard.GenerationPins() as pins:
        node = guard.managed_runtime(confirmed=True)[0]
        pins.pin(node)
        with guard.open_sealed(node, executable=True) as (_, fd):
            digest = guard.sha256(fd)
            expected = ":".join(map(str, guard.identity(os.fstat(fd))))
        with guard.open_sealed(CURRENT, stat.S_ISDIR, links=guard.release_links()) as (release, _):
            pins.pin(release)
            tree, legacy = guard.check_recovery_release(release)
            require(not legacy)
            boot = guard._IngressBoot(node, digest, expected, tree, journal, guard.IngressOperation.ONLINE,
                                      guard._health_stamps(node, journal))
            guard._require_health_selection(boot)
            binding = guard._boot_binding(boot, (guard.check_code_tree(guard.SERVER), tree), lock)
            request = dict(binding=binding, gid=os.fstat(lock).st_gid, expired=expired)
            subprocess.run([node, "--input-type=module", "-e",
                            f"import {{verifySeal}} from '{ACCESS}'; await verifySeal()"],
                           input=json.dumps(request), text=True, check=True, timeout=20,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            guard._require_health_selection(boot)


def handoff(guard, *, expired=False):
    with guard.open_sealed(guard.MUTATION_PATH) as (_, lock):
        info = guard.exclude(lock, guard.MUTATION_PATH)
        guard.require_restore_complete()
        setup, staging, journal = guard.boot_journals()
        require(not setup and not staging and journal)
        state = []
        for path in (JOURNAL, SETTINGS + "ingress-nginx.conf", SETTINGS + "ingress-management.json"):
            with guard.open_sealed(path) as (_, fd):
                stamp = guard.file_version(os.fstat(fd))
                require(stamp[1] <= 192 * 1024 and os.fstat(fd).st_nlink == 1)
                try:
                    os.lstat(path + ".server-setup-tmp")
                except FileNotFoundError:
                    pass
                else:
                    raise ValueError("Interrupted staging")
                state.append((stamp, guard.sha256(fd)))
        verify_seal(guard, lock, journal, expired)
        require(guard.boot_journals() == (False, False, journal))
        digest = lambda value: hashlib.sha256(json.dumps(value).encode()).hexdigest()
        return dict(files=digest(state), lock=digest([os.fstatvfs(lock).f_fsid, guard.file_version(info)]))


def refuse_expired():
    guard = runtime()
    try:
        guard._complete_boot_ingress()
    except guard._ExpiredIngress:
        return
    raise ValueError("Expired ingress completion succeeded")


def expired(guard):
    retained = json.loads(EVIDENCE.read_text().splitlines()[-1])
    require(retained["phase"] == "ingress-retained")
    require(retained["boot"] != show("stage0-record.service", "InvocationID"))
    require(show(AUTH, "Result") == "exit-code" and show(AUTH, "ActiveState") == "failed")
    require(show(AUTH, "ExecMainStatus") == "1")
    # Observe PID 1's result before the diagnostic unit reloads the manager.
    result = scheduled_refusal(guard)
    before = handoff(guard, expired=True)
    require(before["lock"] != retained["lock"] and before["files"] == retained["files"])
    sandbox(" ".join(PYTHON) + f""" -c "import runpy; runpy.run_path('{HERE}')['refuse_expired']()" """)
    require(handoff(guard, expired=True) == before)
    record("ingress-expired", stoppedRefused=True, onlineRefused=True, diagnosticRefused=True, **before, **result)


if __name__ == "__main__":
    try:
        if sys.argv[1:] == ["expired"]:
            expired(runtime())
        elif sys.argv[1:] == ["retained"]:
            require(show(AUTH, "Result") == "success" and show(AUTH, "ActiveState") == "active")
            record("ingress-retained", runtime="confirmed-fixture", **handoff(runtime()))
        elif len(sys.argv) == 3 and sys.argv[1] == "access":
            access(runtime(), sys.argv[2])
        else:
            sys.exit(64)
    except Exception:
        sys.exit("Restricted ingress evidence unavailable")
