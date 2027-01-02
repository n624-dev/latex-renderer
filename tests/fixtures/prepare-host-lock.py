"""Run the deployment handoffs with disposable files and no host operations."""
from contextlib import nullcontext
import fcntl
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shlex
import subprocess
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace

HERE = Path(__file__).resolve()
SCRIPTS = HERE.parents[2] / "deploy/scripts"
ENTRIES = ("journal.json", "ingress-reload.json", "journal.json.server-setup-tmp",
           "ingress-reload.json.server-setup-tmp")


def guarded(driver, root, *args):
    # Keep deployment_driver's environment, fd selection and exec_shell.
    # Substitute only the sealed inputs and the runtime generation pins.
    spec = importlib.util.spec_from_file_location("runtime", SCRIPTS / "privileged-runtime.py")
    runtime = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(runtime)
    script = Path(root) / "deploy/scripts" / (driver + ".sh")
    with (Path(root) / "node").open("rb") as node, script.open("rb") as source:
        tree = SimpleNamespace(digests={str(script): hashlib.sha256(script.read_bytes()).hexdigest()},
                               revalidate=lambda: None)
        runtime.deployment_tools = lambda pins: nullcontext((str(node.name), None, node.fileno()))
        runtime.deployment_tree = lambda pins, path: tree
        # A preceding guard can pass the descriptors without inspecting
        # these entries. Exercise the release's own admission independently.
        runtime.boot_journals = lambda: (False, False, None)
        runtime.open_sealed = lambda path: nullcontext((path, source.fileno()))
        runtime.deployment_driver(SimpleNamespace(pin=lambda *paths: None, locks={}), driver, root, list(args))


def section(text, first, end):
    start = text.index(first)
    return text[start:text.index(end, start)]


def stage(root, node, fault):
    scripts = root / "deploy/scripts"
    scripts.mkdir(parents=True)
    (root / "node").symlink_to(node)
    # Model the compatibility bind with two references to the same directory.
    # Use the test account as the protected owner and an already provisioned
    # inode. The actual descriptor checks and flock calls run unchanged.
    for name in ("mutation-lock", "legacy-mutation-holder", "direct-mutation-lock", "release-retention",
                 "server-install-store", "inherited-mutation-lock", "update-recovery-host"):
        file = name + ".mjs"
        text = (SCRIPTS / file).read_text()
        for path in ("/run/latex-renderer-mutation", "/run/latex-renderer"):
            text = text.replace('"' + path + '"', '"' + str(root / "locks") + '"')
        text = text.replace("/var/lib/latex-renderer-restore", str(root / "restore"))
        text = text.replace("/var/lib/latex-renderer-update-recovery", str(root / "recovery"))
        text = text.replace("/var/lib/latex-renderer/", str(root / "data") + "/")
        text = text.replace("/etc/latex-renderer/update-recovery.json", str(root / "policy.json"))
        text = text.replace("/opt/latex-renderer", str(root / "app"))
        text = text.replace("/etc/latex-renderer/installation-transaction", str(root / "transaction"))
        if name == "server-install-store":
            text = text.replace('parent === "/"', "parent === " + repr(str(root)))
            text = text.replace("uid = 0)", "uid = process.getuid())")
            text = text.replace("gid: this.uid", "gid: process.getgid()")
        text = text.replace("process.getuid() !== 0", "process.getuid() !== " + str(os.getuid()))
        text = text.replace("process.geteuid() !== 0", "process.geteuid() !== " + str(os.geteuid()))
        text = text.replace("rootUid = 0,", "rootUid = process.getuid(),")
        text = text.replace("uid: 0,", "uid: process.getuid(),")
        text = text.replace("gid = applicationRuntimeGroup()", "gid = process.getgid()")
        if name == "direct-mutation-lock":
            text = text.replace("await prepareRuntimeMutationLockForPath(directory, { rootUid, gid });",
                                'await open("refreshed", "w").then(file => file.close());')
            if fault == "acquired":
                text = text.replace("await assertInstallationSettled(undefined,", 'await open("transaction/ingress-reload.json", "wx")'
                                    '.then(file => file.close());\n      await assertInstallationSettled(undefined,')
        if name == "legacy-mutation-holder":
            text = text.replace("socketDirectory,\n    0,", "socketDirectory,\n    process.getuid(),")
            text = text.replace("openHostMutationLockForPath(directory, 0)", "openHostMutationLockForPath(directory, process.getuid())")
        if name == "release-retention":
            text = text.replace("sealed(root, 0, true)", "sealed(root, process.getuid(), true)")
            text = text.replace("options.currentLink, 0)", "options.currentLink, process.getuid())")
        text = text.replace("openHostMutationLockForPath(HOST_MUTATION_DIRECTORY, 0)",
                            "openHostMutationLockForPath(HOST_MUTATION_DIRECTORY, process.getuid())")
        (scripts / file).write_text(text)
    (scripts / "release-assembly.mjs").write_text(
        'if (process.argv[2] !== "--assert-sealed-control-tree") process.exit(93);\n')
    for path in SCRIPTS.glob("*.mjs"):
        if not (scripts / path.name).exists():
            (scripts / path.name).symlink_to(path)

    driver = (SCRIPTS / "deploy-production-release.sh").read_text()
    # Skip only the host tool prerequisites. Keep both guarded handoffs
    # and the driver's empty cleanup paths and initial phase flags.
    driver = (driver[:driver.index("if ! command -v setfacl")] +
              section(driver, "source_root=$(CDPATH=", "web_service=") +
              section(driver, "temporary_root=\n", '. "$source_root/deploy/scripts/deployment-checks.sh"') +
              """
record_phase() { :; }
deployment_report_failure() { :; }
""" +
              section(driver, "acquire_direct_mutation_lock() {", "\n# The final production") +
              section(driver, "agent_guard=\ncleanup() {", "\nenvironment_file=") +
              section(driver, 'if [ "${2:-}" = --direct-mutation-lock-held ] &&', "\ntemporary_root=") +
              "\n" + section(driver, 'record_phase switching', "# Keep the guard"))
    prepare = (SCRIPTS / "prepare-host.sh").read_text()
    # Stub the first host mutations. Probe from a separate open description
    # at each mutation, inside the descriptor-hidden block and inside ln.
    probes = "cd " + shlex.quote(str(root)) + """
probe() {
  status=0
  /usr/bin/flock -n -E 75 locks/mutation.lock true 8<&- 9<&- || status=$?
  [ "$status" = 75 ] || exit 91
  echo "$1" >> events
}
id() { return 1; }
useradd() { probe useradd; }
install() { probe install; }
ln() { probe select; command ln "$@"; }
"""
    prepare = (prepare[:prepare.index("if ! command -v setfacl")] +
               section(prepare, "source_root=$(CDPATH=", "selection_lock=") + probes +
               ("echo pending > transaction/journal.json\n" if fault == "pending" else "") +
               section(prepare, "selection_lock=", "# Stage the independent") +
               section(prepare, "application_rollback=", '    installer="$source_root') +
               "    probe forward ;;\n" +
               section(prepare, "  1)\n", "    # Keep the verified host") +
               "    probe rollback ;;\n  *) exit 64 ;;\nesac\n" +
               section(prepare, "# Keep the locks in this shell", "previous_release=") +
               '  /bin/sh -ec "test ! -e /proc/self/fd/8 && test ! -e /proc/self/fd/9"\n' +
               "  probe hidden\n" + ("  exit 72\n" if fault == "failure" else "") +
               section(prepare, "} 8<&- 9<&-", "# Activate only") +
               {"lost": "exec 9<&-\n", "unlocked": "/usr/bin/flock --unlock 9\n",
                "drift": "mv locks/mutation.lock locks/old; touch locks/mutation.lock; chmod 440 locks/mutation.lock\n",
                "late": "echo committed > transaction/journal.json\n",
                "late-ingress": "echo committed > transaction/ingress-reload.json\n",
                "late-stage": "echo partial > transaction/ingress-reload.json.server-setup-tmp\n"}.get(fault, "") +
               section(prepare, "# Activate only", 'echo "Host preparation complete.'))
    for name, body in (("prepare-host", prepare), ("deploy-production-release", driver)):
        body = body.replace('$(id -u)', '0').replace("/usr/local/libexec/privileged-runtime.py", shlex.quote(str(HERE)))
        body = body.replace("/opt/latex-renderer", str(root / "app"))
        (scripts / (name + ".sh")).write_text(body)


def collection(root, node):
    stage(root, node, "")
    scripts = root / "deploy/scripts"
    app = root / "app"
    staging = app / "update-staging"
    releases = app / "releases"
    transaction = root / "transaction"
    lock = root / "locks/mutation.lock"
    for path in (transaction, staging, releases, lock.parent):
        path.mkdir(mode=0o700, parents=True)
    app.chmod(0o700)
    lock.parent.chmod(0o750)
    lock.touch()
    lock.chmod(0o440)
    current, previous, stale = [f"v1.0.{n}-aaaaaaaaaaaa" for n in range(3)]
    for n, name in enumerate((current, previous, stale)):
        path = releases / name
        path.mkdir(mode=0o750)
        manifest = path / ".latex-renderer-release.json"
        manifest.write_text(json.dumps({"version": f"1.0.{n}", "commit": "a"*40}))
        manifest.chmod(0o600)
    (app / "current").symlink_to(releases / current)
    host = scripts / "update-recovery-host.mjs"

    def run(*args, success=True, passed=()):
        result = subprocess.run(args, cwd=root, env={"PATH": "/usr/bin:/bin"}, pass_fds=passed,
                                stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=10)
        assert (result.returncode == 0) == success, (args, result.stderr, result.stdout)
        return result

    # The actual prune shell and collector, with no Docker, database or host paths.
    # Inject a conflict from the last preview lookup, after driver admission.
    prune = (SCRIPTS / "prune-production-artifacts.sh").read_text()
    prune = prune.replace("/opt/latex-renderer", str(app)).replace("/etc/latex-renderer/renderer.env", "renderer.env")
    prune = prune.replace("/var/lib/latex-renderer-image-manager/state.json", "absent")
    prune = prune.replace("$(id -u)", "0").replace('$(id -u "$worker_user")', "10")
    prune = prune.replace(section(prune, "rootless_docker() {", "rootless_docker image inspect"), """
rootless_docker() {
  [ ! -e /proc/self/fd/9 ] && [ ! -e /proc/self/fd/8 ] || exit 91
  [ "$1 $2" = "image inspect" ] || exit 92
  echo "$configured_image"
}
""")
    prune = prune.replace(section(prune, "read_preview_runtimes() {", "preview_runtimes=$(read_preview_runtimes)"), """
read_preview_runtimes() {
  [ ! -e /proc/self/fd/9 ] && [ ! -e /proc/self/fd/8 ] || exit 93
  if [ -e inject ]; then echo opaque > transaction/ingress-reload.json; fi
  echo protected
}
""")
    (scripts / "prune-production-artifacts.sh").write_text(prune)
    (root / "renderer.env").write_text("RENDERER_IMAGE=sha256:" + "a"*64 + "\n")
    driver = (SCRIPTS / "deploy-production-release.sh").read_text()
    fragment = section(driver, "deployment_checkpoint artifact-pruning\n", "if [ -f \"$source_root/deploy/scripts/install-n624")
    command = """
deployment_checkpoint() { :; }
exec 9<&3 3<&- 8<&-
export LATEX_RENDERER_DEPLOY_NODE="$PWD/node"
source_root=$PWD
tools_root=$PWD/older
release_id=$1
retention="$source_root/deploy/scripts/release-retention.mjs"
selection_lock=$("$LATEX_RENDERER_DEPLOY_NODE" "$retention" admit)
""" + fragment
    with lock.open("rb") as handle:
        assert handle.fileno() == 3
        fcntl.flock(handle, fcntl.LOCK_EX)
        (root / "inject").touch()
        args = ("/bin/sh", "-ec", command, "driver", current)
        assert "Recover installation" in run(*args, success=False, passed=(3,)).stderr
        assert (transaction / ENTRIES[1]).read_text() == "opaque\n"
        (transaction / ENTRIES[1]).unlink()
        (root / "inject").unlink()
        assert "no-retention-ledger" in run(*args, passed=(3,)).stdout
    assert "Missing deployment lock" in run(node, scripts / "release-retention.mjs", "collect", current, success=False).stderr

    ledger = staging / "release-retention.json"
    ledger.write_text(json.dumps({"format": 1, "previous": previous, "successful": [], "deleting": []}))
    ledger.chmod(0o600)
    helper = staging / ".gc-privileged-rollback-ABCDEF"
    helper.mkdir(mode=0o700)
    (helper / "payload").write_text("rollback")
    recovery = root / "recovery"
    point = "rp-1000000000000-123456789abc"
    for name in ("", "points", "trash", "staging", "points/" + point,
                 "trash/rp-1000000000000-abcdefabcdef", "staging/work-ABCDEF"):
        (recovery / name).mkdir(mode=0o700)
    archive = recovery / "points" / point / "recovery.tar.age"
    archive.write_bytes(b"old")
    summary = archive.with_name("summary.json")
    summary.write_text(json.dumps({"format": 1, "createdAt": 1, "id": point,
                                   "archive": {"bytes": 3, "sha256": hashlib.sha256(b"old").hexdigest()}}))
    residue = recovery / ".state-aaaaaaaaaaaa"
    residue.write_bytes(b"unfinished")
    for file in (archive, summary, residue):
        file.chmod(0o600)

    def snapshot():
        return {p: (p.stat().st_ctime_ns, p.read_bytes() if p.is_file() else None)
                for parent in (app, recovery) for p in parent.rglob("*")}

    before = snapshot()
    for name in ENTRIES:
        evidence = transaction / name
        evidence.write_bytes(b"opaque")
        evidence.chmod(0)
        info = evidence.stat()
        assert "Recover installation" in run(node, host, "gc", success=False).stderr
        assert snapshot() == before
        assert evidence.stat().st_ctime_ns == info.st_ctime_ns and evidence.stat().st_atime_ns == info.st_atime_ns
        evidence.unlink()
    transaction.chmod(0o750)
    assert "Recover installation" in run(node, host, "gc", success=False).stderr
    assert snapshot() == before
    transaction.chmod(0o700)
    (transaction / ENTRIES[1]).write_text("pending")
    assert point in run(node, host, "status").stdout
    assert archive.read_bytes() == b"old"
    (transaction / ENTRIES[1]).unlink()
    assert "release.retention_completed" in run(node, host, "gc").stdout
    assert not helper.exists() and not residue.exists()
    assert all(not list((recovery / name).iterdir()) for name in ("points", "trash", "staging"))
    assert sorted(p.name for p in releases.iterdir()) == [current, previous]
    assert json.loads(ledger.read_text())["successful"] == []


def exercise(root, node, route, fault=""):
    stage(root, node, fault)
    transaction = root / "transaction"
    transaction.mkdir(mode=0o700)
    (root / "locks").mkdir()
    (root / "locks").chmod(0o750)
    lock = root / "locks/mutation.lock"
    lock.touch()
    lock.chmod(0o440)
    current = root / "app/current"
    prior = root / "app/releases/v1.0.0-aaaaaaaaaaaa"
    prior.mkdir(parents=True)
    (prior / ".latex-renderer-release.json").write_text('{"version":"1.0.0","commit":"' + "a"*40 + '"}')
    (root / "app/update-staging").mkdir()
    if route != "initial":
        current.symlink_to(prior)
    if fault == "journal" or fault in ENTRIES:
        evidence = transaction / ("journal.json" if fault == "journal" else fault)
        evidence.write_bytes(b'{"phase":"committed"')
        evidence.chmod(0)
        before = evidence.stat()
    if fault == "uncertain":
        transaction.chmod(0o750)
    if fault == "multiple":
        for name in ENTRIES:
            (transaction / name).symlink_to("missing")
    env = {"PATH": "/usr/bin:/bin"}
    helper = route in ("helper", "legacy", "rollback")
    if route == "legacy":
        env.update(UPDATE_MANAGER_STATE_ROOT="/var/lib/latex-renderer/update-manager",
                   UPDATE_MANAGER_SOCKET="/run/latex-renderer/update-manager.sock")
    elif helper:
        env["LATEX_RENDERER_PARENT_MUTATION_LOCK"] = "application-update"
    if route in ("rollback", "legacy"):
        if route == "rollback":
            env["LATEX_RENDERER_APPLICATION_ROLLBACK"] = "1"
        tools = root / "tools"
        tools.mkdir()
        (tools / "deploy/scripts").mkdir(parents=True)
        for path in (root / "deploy/scripts").iterdir():
            target = tools / "deploy/scripts" / path.name
            if route == "legacy" and path.name == "prepare-host.sh":
                target.write_text("exit 94\n")
            else:
                target.symlink_to(path)
        (tools / "node").symlink_to(node)
        env["LATEX_RENDERER_DEPLOY_TOOLS_ROOT"] = str(tools)
    if route == "source":
        env["LATEX_RENDERER_PREPARE_SOURCE"] = str(root)
    if fault == "flag":
        env["LATEX_RENDERER_DIRECT_MUTATION_LOCK"] = "true"
    standalone = route in ("source", "standalone")
    script = "prepare-host.sh" if standalone else "deploy-production-release.sh"
    with (root / "other" if fault == "wrong" else lock).open("rb" if fault != "wrong" else "w+b") as handle:
        if fault != "open":
            fcntl.flock(handle, fcntl.LOCK_EX)
        inherited = ()
        if helper and fault != "missing":
            assert handle.fileno() == 3
            inherited = (3,)
        elif fault != "busy":
            handle.close()
        result = subprocess.run(["/bin/sh", str(root / "deploy/scripts" / script), "next"],
                                cwd=root, env=env, pass_fds=inherited, stdin=subprocess.DEVNULL,
                                text=True, capture_output=True, timeout=15)
        if inherited and fault != "open":
            with Path(handle.name).open("rb") as probe:
                try:
                    fcntl.flock(probe, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    pass
                else:
                    raise AssertionError("Driver released the helper's lock")
    with lock.open("rb") as probe:
        fcntl.flock(probe, fcntl.LOCK_EX | fcntl.LOCK_NB)
    events = (root / "events").read_text().splitlines() if (root / "events").exists() else []
    detail = (route, fault, result.returncode, result.stderr, events)
    assert (result.returncode == 0) == (not fault), detail
    if fault == "failure":
        assert result.returncode == 72, detail
    assert current.readlink() == (prior if fault else root / "app/releases/next"), detail
    if fault == "journal" or fault in ENTRIES:
        assert evidence.stat().st_ctime_ns == before.st_ctime_ns, detail
        assert evidence.stat().st_atime_ns == before.st_atime_ns, detail
        evidence.chmod(0o600)
        assert evidence.read_bytes() == b'{"phase":"committed"', detail
    if fault == "multiple":
        assert all(os.readlink(transaction / name) == "missing" for name in ENTRIES), detail
    if fault == "acquired":
        assert (transaction / "ingress-reload.json").read_bytes() == b"", detail
        assert not (root / "refreshed").exists(), detail
    if fault == "late":
        assert (transaction / "journal.json").read_bytes() == b"committed\n", detail
    if fault == "late-ingress":
        assert (transaction / "ingress-reload.json").read_bytes() == b"committed\n", detail
    if fault == "late-stage":
        assert (transaction / ENTRIES[-1]).read_bytes() == b"partial\n", detail
    if fault == "pending":
        assert (transaction / "journal.json").read_bytes() == b"pending\n", detail
    if fault in ("busy", "journal", "pending", "open", "wrong", "missing", "flag",
                 "multiple", "uncertain", "acquired", *ENTRIES):
        assert not events and not (root / "app/update-staging/release-retention.json").exists(), detail
    else:
        policy = "rollback" if route == "rollback" else "forward"
        assert events == ["useradd", "install", "install", policy, "hidden"] + ([] if fault else ["select"]), detail


if sys.argv[1] == "deployment-driver":
    guarded(*sys.argv[2:])
else:
    with TemporaryDirectory() as directory:
        collection(Path(directory), sys.argv[1])
    for route in ("initial", "direct", "helper", "legacy", "rollback", "standalone", "source"):
        with TemporaryDirectory() as directory:
            exercise(Path(directory), sys.argv[1], route)
    for route, faults in (("source", ("busy", "flag", "journal", "pending", "lost", "failure", "late", "drift", "unlocked")),
                          ("helper", ("missing", "open", "wrong", "journal", "pending", "failure", "lost")),
                          ("direct", ("journal", "pending", "failure", "acquired", "multiple", *ENTRIES)),
                          ("standalone", ("uncertain", "late-ingress")),
                          ("legacy", (ENTRIES[-1], "late-stage")),
                          ("rollback", (ENTRIES[1], ENTRIES[2], "late-ingress"))):
        for fault in faults:
            with TemporaryDirectory() as directory:
                exercise(Path(directory), sys.argv[1], route, fault)
