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
STAGE = Path("/run/transition-stage")
OBSERVER = Path("/run/systemd/system/stage0-ingress-check.service")
PROFILE_PROPERTIES = ("User", "Group", "ProtectSystem", "ProtectHome", "ReadWritePaths", "PrivateNetwork",
                      "PrivateTmp", "ProtectProc", "ProcSubset", "CapabilityBoundingSet", "NoNewPrivileges")
# The service reports only an exit status. Reserve 39 for an unknown check.
ACCESS_BASE = 40
ACCESS_STAGES = ("guest", "imports", "lock", "idle", "configuration", "runtime", "modules", "account",
                 "service", "exec-start", "interface", "workers", "cgroup", "signals", "io", "tcp", "file",
                 "compare-service", "compare-sample", "final-idle", "release")
GUARDS = ("refresh-host-runtime.mjs", "server-install-files.mjs", "server-install-store.mjs",
          "release-retention.mjs", "host-mutation-policy.mjs", "inherited-mutation-lock.mjs",
          "mutation-lock.mjs", "host-runtime-generation.mjs", "host-mutation-boot.mjs",
          "ingress-reload-entry.mjs", "ingress-reload.mjs", "ingress-reload-store.mjs")


def require(condition):
    if not condition:
        raise ValueError("Missing restricted ingress evidence")


def stage(detail):
    STAGE.write_text("ingress-" + detail)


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


def run(*args, env=None):
    return subprocess.run(args, check=True, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, timeout=120, text=True, env=env).stdout.strip()


def show(unit, name):
    return run("/usr/bin/systemctl", "show", "--property=" + name, "--value", unit)


def monotonic_usec(query, unit, field):
    # systemctl can format USec properties as durations. Keep the D-Bus uint64.
    interface = {"timer": "Timer", "service": "Service", "target": "Unit"}[unit.rsplit(".", 1)[1]]
    path = "/org/freedesktop/systemd1/unit/" + unit.replace("-", "_2d").replace(".", "_2e")
    value = json.loads(query("/usr/bin/busctl", "--system", "--json=short", "get-property",
                             "org.freedesktop.systemd1", path, "org.freedesktop.systemd1." + interface, field))
    require(type(value) is dict and set(value) == {"type", "data"} and value["type"] == "t")
    require(type(value["data"]) is int and 0 <= value["data"] < 2**64)
    return value["data"]


def require_unstarted(query):
    require(monotonic_usec(query, ONLINE, "ExecMainStartTimestampMonotonic") == 0)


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


def first_cell(applied):
    return (applied.get("mode") == "compact" and applied.get("architecture") == "amd64" and
            applied["baseline"]["tag"] == "v1.7.4" and freedesktop_os_release()["ID"] == "debian")


def digest(value):
    return hashlib.sha256(json.dumps(value).encode()).hexdigest()


def pair_identity(guard, lock):
    pair = guard._update_pair()
    require(isinstance(pair, tuple) and len(pair) == 2)
    info = os.fstat(lock)
    return dict(pair=digest(pair), lock=digest([os.fstatvfs(lock).f_fsid, guard.file_version(info)]))


def check_build(guard, release, applied):
    manifest = guard.runtime_policy(release + "/.latex-renderer-release.json")
    require(manifest.get("validationOnly") is True and manifest["repository"] == "n624-dev/latex-renderer")
    require(manifest["commit"] == applied["commit"] and
            os.path.basename(release) == "v" + manifest["version"] + "-" + applied["commit"][:12])
    state = guard.updater_state()
    require(state["current"] == applied["slot"] and state["pending"] is None and state["candidate"] is None)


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
            routes = first_cell(applied)
            if routes:
                stage("profile")
                check_build(guard, release, applied)
                require(guard._ingress_update_qualification() == (pair, "runtime-unconfirmed"))
                before = pair_identity(guard, locks[0])
                stage("rollback-refusal")
            # Only rehearse refusal. Retain the historical files and never
            # substitute a qualified host or override the installation veto.
            require(guard._apply_update_ingress(pins, previous, version, pair, slot) == "rollback-incompatible")
            require(guard._update_pair() == pair)
            guard.require_updater_journals_idle()
            # The fixture already installed the current managed pair. Exercise
            # the real nested provider and both snapshots on its no-op path.
            if routes:
                stage("current-pair")
            guard._run_nested_ingress(pins, guard.IngressOperation.APPLY, release)
            guard.require_updater_journals_idle()
            require(guard._update_pair() == pair)
            node, _ = guard.active_node(pins)
        # Separate permission probe below takes the same lock afresh.
    if not routes:
        run(node, "--input-type=module", "-e", f"import {{helperAccess}} from '{ACCESS}'; await helperAccess()")
        return
    stage("candidate")
    worker = run(node, "--input-type=module", "-e",
                 f"import {{candidateRoutes}} from '{ACCESS}'; console.log(await candidateRoutes())",
                 env=guard.service_environment())
    require(re.fullmatch("[0-9a-f]{64}", worker) and worker != "0" * 64)
    stage("candidate-after")
    with ExitStack() as stack:
        locks = guard.admission_locks(stack, ["updater-helper"])
        require(len(locks) == 2 and pair_identity(guard, locks[0]) == before)
        guard.require_restore_complete()
        guard.require_updater_journals_idle()
        require(guard._ingress_update_qualification() == (pair, "runtime-unconfirmed"))
        check_build(guard, release, applied)
        guard.require_boot_selection(release)
        print(worker, before["pair"], before["lock"])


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


def observer_command(node):
    stages = ",".join(ACCESS_STAGES)
    return (f"""{node} --input-type=module -e "import {{onlineAccess}} from '{ACCESS}'; """
            f"""await onlineAccess().catch(e => {{ process.exitCode = {ACCESS_BASE} + '{stages}'.split(',').indexOf(e.stage) }})" """)


def observer_unit(command, profile):
    stage("observer-cat")
    contents = run("/usr/bin/systemctl", "cat", profile)
    stage("observer-profile")
    lines = observer_profile(contents, profile)
    return "\n".join([*lines, "[Service]", "ExecStart=", "ExecStart=" + command,
                      "RemainAfterExit=yes", "StandardOutput=null", "StandardError=null", ""])


def install_observer(contents):
    stage("observer-create")
    with OBSERVER.open("x") as unit:
        unit.write(contents)
    stage("observer-reload")
    run("/usr/bin/systemctl", "daemon-reload")


def prepare_observer(guard):
    # Both probes require the live listener's ExecStartEx PID. Never reload
    # the manager between starting that listener and sampling its commands.
    installed_profile(guard, probe="prepare")
    stage("observer-runtime")
    with guard.GenerationPins() as pins:
        require(guard.independent_runtime())
        node, _ = guard.active_node(pins)
        install_observer(observer_unit(observer_command(node), ONLINE))
    stage("listener")


def compare_profile(profile, when):
    for key in PROFILE_PROPERTIES:
        stage(when + "-" + key.lower())
        value = show(OBSERVER.name, key)
        require(value and value == show(profile, key))


def check_fragment(unit, path, prefix, probe=None):
    stage(prefix + "fragment")
    require(show(unit, "FragmentPath") == path)
    stage(prefix + "dropins")
    require(not show(unit, "DropInPaths"))
    reload_prefix = prefix + probe + "-" if probe else prefix
    stage(reload_prefix + ("query" if probe else "stale"))
    reload_needed = show(unit, "NeedDaemonReload")
    if probe and reload_needed != "no":
        stage(reload_prefix + ("stale" if reload_needed == "yes" else "invalid"))
    require(reload_needed == "no")
    stage(prefix + "loaded")
    require(show(unit, "LoadState") == "loaded")


def sandbox(command, profile, *, install=False):
    contents = observer_unit(command, profile)
    if install:
        # This boot's real scheduler result has already been checked.
        install_observer(contents)
    name = OBSERVER.name
    check_fragment(name, str(OBSERVER), "observer-")
    stage("observer-bytes")
    require(OBSERVER.read_bytes() == contents.encode())
    stage("observer-inactive")
    require(show(name, "ActiveState") == "inactive")
    compare_profile(profile, "before")
    stage("observer-start")
    try:
        run("/usr/bin/systemctl", "start", name)
    except subprocess.CalledProcessError:
        if show(name, "Result") == "exit-code" and show(name, "ExecMainCode") == "1":
            status = show(name, "ExecMainStatus")
            codes = {str(i): step for i, step in enumerate(ACCESS_STAGES, ACCESS_BASE)}
            if install and status in ("20", "21", "22"):
                stage({"20": "expired-runtime", "21": "expired-completion", "22": "expired-accepted"}[status])
            elif not install and profile == ONLINE and status in codes:
                stage("access-" + codes[status])
            elif status in ("1", str(ACCESS_BASE - 1)):
                stage("observer-access")
        raise
    compare_profile(profile, "after")
    stage("observer-result")
    require(show(name, "Result") == "success" and show(name, "ActiveState") == "active")
    require(show(name, "SubState") == "exited" and show(name, "ExecMainStatus") == "0")


def installed_profile(guard, *, probe=None):
    root = "/etc/systemd/system/"
    units = ((TIMER, "timer-"), (ONLINE, "service-"))
    for unit, prefix in units:
        path = root + unit
        check_fragment(unit, path, prefix, probe)
        stage(prefix + "manual")
        require(show(unit, "RefuseManualStart") == "yes")
        stage(prefix + "bytes")
        with guard.open_sealed(path) as (_, fd):
            require(guard.sha256(fd) == hashlib.sha256((SOURCE.parent / "systemd" / unit).read_bytes()).hexdigest())
    stage("timer-link")
    require(os.readlink(root + "timers.target.wants/" + TIMER) == "../" + TIMER)
    for unit, prefix in units:
        for key in ("Requires", "Wants", "Before"):
            stage(prefix + key.lower())
            edges = set(show(unit, key).split())
            if unit == TIMER and key == "Before":
                edges.discard(ONLINE)  # implicit timer ordering
            require(not any(edge.startswith("latex-renderer-") or edge == "multi-user.target" for edge in edges))
    for key, expected in (("User", "root"), ("Group", "latex-renderer"), ("ProtectSystem", "strict"),
                          ("NoNewPrivileges", "yes")):
        stage("service-" + key.lower())
        require(show(ONLINE, key) == expected)
    stage("service-readwritepaths")
    require(show(ONLINE, "ReadWritePaths").removeprefix("-") == SETTINGS + "installation-transaction")


def scheduled_result(guard, *, expired):
    # OnBootSec is relative to PID 1 startup in the guest. The timer can
    # enqueue the job before multi-user.target, but ExecStart must wait.
    deadline = time.monotonic() + 145
    state = "failed" if expired else "inactive"
    if not expired:
        stage("timer-elapsed")
    while True:
        active = show(ONLINE, "ActiveState")
        if not expired and active == "failed":
            stage("online-result")
            raise ValueError("Installed HTTPS completion failed")
        if active == state:
            timer = show(TIMER, "SubState")
            if timer == "elapsed" or (expired and timer != "running"):
                break
        require(time.monotonic() < deadline)
        time.sleep(1)
    installed_profile(guard)
    stage("timer-elapsed")
    require(show(TIMER, "ActiveState") == "active" and show(TIMER, "SubState") == "elapsed")
    stage("timer-trigger")
    require(show(TIMER, "Triggers") == ONLINE and show(ONLINE, "TriggeredBy") == TIMER)
    require({"multi-user.target", AUTH} <= set(show(ONLINE, "After").split()))
    stage("timer-read")
    trigger = monotonic_usec(run, TIMER, "LastTriggerUSecMonotonic")
    ready = monotonic_usec(run, "multi-user.target", "ActiveEnterTimestampMonotonic")
    start = monotonic_usec(run, ONLINE, "ExecMainStartTimestampMonotonic")
    recovered = monotonic_usec(run, AUTH, "ExecMainExitTimestampMonotonic")
    stage("timer-order")
    require(0 < trigger <= start and 0 < ready <= start)
    require(0 < recovered <= start)
    if not expired:
        stage("online-result")
        require(show(ONLINE, "Result") == "success" and show(ONLINE, "ExecMainStatus") == "0")
        require(show(ONLINE, "ExecMainCode") == "1")
        require(show(AUTH, "Result") == "success" and show(AUTH, "ActiveState") == "active")
        stage("listener")
        listener = "latex-renderer-ingress.service"
        require(show(listener, "ActiveState") == "active" and show(listener, "SubState") == "running")
        stage("timer-read")
        finished = monotonic_usec(run, ONLINE, "ExecMainExitTimestampMonotonic")
        listening = monotonic_usec(run, listener, "ExecMainStartTimestampMonotonic")
        stage("timer-order")
        require(recovered <= listening <= start < finished)
        return dict(timer=TIMER, service=ONLINE, afterTarget=True, status=0)
    stage("service-refusal")
    require(show(ONLINE, "Result") == "exit-code" and show(ONLINE, "ExecMainStatus") == str(os.EX_CONFIG))
    return dict(timer=TIMER, service=ONLINE, afterTarget=True, status=os.EX_CONFIG)


def scheduled_refusal(guard):
    return scheduled_result(guard, expired=True)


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
        if first_cell(applied):
            stage("selection")
            require(guard._retained_update(selected, previous))
            require(selected.digests[release + "/.latex-renderer-updater.json"] == applied["slot"])
            guard._check_completion_units(selected)
        for path, name in ((GUARD, "privileged-runtime.py"), (HELPER, "update-manager-helper-launcher.sh")):
            with guard.open_sealed(path, executable=True) as (_, fd):
                require(guard.sha256(fd) == hashlib.sha256((SOURCE / name).read_bytes()).hexdigest())
        command = helper_command((SOURCE / "update-manager-helper-launcher.sh").read_text(), guard.BUILD_UNSET)
        selected.revalidate()
        previous.revalidate()
        require(guard.independent_runtime())
        node, _ = guard.active_node(pins)
    stage("helper")
    result = run(*command)
    if first_cell(applied):
        require(re.fullmatch("[0-9a-f]{64}( [0-9a-f]{64}){2}", result))
        worker, pair, lock = result.split()
    else:
        require(not result)
    record("ingress-helper", image=freedesktop_os_release()["ID"], selected=True, rollback=rollback_ok,
           controller="strict", runtime="registered", updateRefusal="rollback-incompatible",
           candidate=True, proc=True, cgroup=True)
    installed_profile(guard, probe="live")
    sandbox(observer_command(node), ONLINE)
    stage("observer-record")
    record("ingress-observer", profile="completion-copy", proc=True, cgroup=True)
    if result:
        record("ingress-candidate", tls="custom", profileRefusal="runtime-unconfirmed",
               slot=applied["slot"], commit=applied["commit"], digest=applied["digest"],
               worker=worker, pair=pair, lock=lock, routes=True, cleanup=True, published=False)
        print(worker)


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
        return dict(files=digest(state), lock=digest([os.fstatvfs(lock).f_fsid, guard.file_version(info)]))


def pending(guard):
    stage("online-pending")
    candidate = json.loads(EVIDENCE.read_text().splitlines()[-1])
    require(candidate["phase"] == "ingress-candidate" and candidate["boot"] == show("stage0-record.service", "InvocationID"))
    with guard.open_sealed(guard.MUTATION_PATH) as (_, lock):
        guard.exclude(lock, guard.MUTATION_PATH)
        guard.require_restore_complete()
        require(pair_identity(guard, lock) == {key: candidate[key] for key in ("pair", "lock")})
        setup, staged, journal = guard.boot_journals()
        require(not setup and not staged and journal)
        with guard.open_sealed(JOURNAL) as (_, fd):
            require(guard.file_version(os.fstat(fd)) == journal and journal[1] <= 192 * 1024)
            envelope = json.loads(os.read(fd, 192 * 1024 + 1))
            decision = envelope["journal"]
            require(set(envelope) == {"journal", "sha256"} and decision["phase"] == "committed")
            require(decision["previousGeneration"] == candidate["worker"] and decision["ingress"]["tlsProvider"] == "custom")
            require(guard.boot_journals() == (False, False, journal))
    record("ingress-pending", worker=candidate["worker"], decision="seeded-commit", pair=candidate["pair"],
           lock=candidate["lock"], runtime="confirmed-fixture")


def online(guard):
    stage("online-boot")
    lines = EVIDENCE.read_text().splitlines()
    candidate, prior = map(json.loads, lines[-2:])
    require(candidate["phase"] == "ingress-candidate" and candidate["tls"] == "custom")
    require(all(candidate[key] == prior[key] for key in ("boot", "worker", "pair", "lock")))
    require(prior["decision"] == "seeded-commit" and prior["runtime"] == "confirmed-fixture")
    require(prior["phase"] == "ingress-pending" and prior["boot"] != show("stage0-record.service", "InvocationID"))
    result = scheduled_result(guard, expired=False)
    stage("online-after")
    with guard.open_sealed(guard.MUTATION_PATH) as (_, lock):
        guard.exclude(lock, guard.MUTATION_PATH)
        guard.require_restore_complete()
        guard.require_updater_journals_idle()
        stage("selection")
        with guard.open_sealed(CURRENT, stat.S_ISDIR, links=guard.release_links()) as (release, _):
            check_build(guard, release, candidate)
        stage("current-pair")
        current = pair_identity(guard, lock)
        require(current["pair"] == prior["pair"] and current["lock"] != prior["lock"])
    stage("online-after")
    record("ingress-online", cleared=True, **result, **current)


def refuse_expired():
    try:
        guard = runtime()
    except (Exception, SystemExit):
        sys.exit(20)
    try:
        guard._complete_boot_ingress()
    except guard._ExpiredIngress:
        return
    except (Exception, SystemExit):
        sys.exit(21)
    sys.exit(22)


def expired(guard):
    stage("expired-retained")
    retained = json.loads(EVIDENCE.read_text().splitlines()[-1])
    require(retained["phase"] == "ingress-retained")
    stage("expired-boot")
    require(retained["boot"] != show("stage0-record.service", "InvocationID"))
    # The boot marker can precede the end of stopped recovery. The installed
    # completion service is ordered after it. Observe both before any reload.
    stage("expired-wait")
    result = scheduled_refusal(guard)
    stage("expired-stopped")
    require(show(AUTH, "Result") == "exit-code" and show(AUTH, "ActiveState") == "failed")
    require(show(AUTH, "ExecMainStatus") == "1")
    stage("expired-before")
    before = handoff(guard, expired=True)
    require(before["lock"] != retained["lock"] and before["files"] == retained["files"])
    # Run the internal online owner independently under the completion
    # service's filesystem restrictions. Never invoke the PID 1 dispatch.
    sandbox(" ".join([*PYTHON, HERE, "refuse-expired"]), ONLINE, install=True)
    stage("expired-after")
    require(handoff(guard, expired=True) == before)
    record("ingress-expired", stoppedRefused=True, onlineRefused=True, diagnosticRefused=True, **before, **result)


if __name__ == "__main__":
    try:
        if sys.argv[1:] == ["refuse-expired"]:
            refuse_expired()
        elif sys.argv[1:] == ["expired"]:
            expired(runtime())
        elif sys.argv[1:] == ["pending"]:
            pending(runtime())
        elif sys.argv[1:] == ["online"]:
            online(runtime())
        elif sys.argv[1:] == ["retained"]:
            require(show(AUTH, "Result") == "success" and show(AUTH, "ActiveState") == "active")
            record("ingress-retained", runtime="confirmed-fixture", **handoff(runtime()))
        elif sys.argv[1:] == ["prepare-observer"]:
            prepare_observer(runtime())
        elif len(sys.argv) == 3 and sys.argv[1] == "access":
            access(runtime(), sys.argv[2])
        else:
            sys.exit(64)
    except Exception:
        sys.exit("Restricted ingress evidence unavailable")
