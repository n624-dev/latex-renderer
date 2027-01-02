"""Read-only installed guard checks. Never replace APP, a digest or a guard."""
import json
import os
import re
import runpy
import stat
import sys


def inspect(guard, root, previous, selected, running, nominated):
    def require(condition):
        if not condition:
            raise ValueError("Unexpected HTTPS generation evidence")

    require(previous != selected and running != nominated)
    releases = []
    for name in (previous, selected):
        require(re.fullmatch(r"v\d+\.\d+\.\d+-rc\.[1-9]\d*-[a-f0-9]{12}", name))
        tree, legacy = guard.check_recovery_release(root + "/releases/" + name)
        require(not legacy)
        guard._check_completion_units(tree)
        releases.append(tree)
    rollback, application = releases
    with guard.open_sealed(root + "/current", stat.S_ISDIR, links=guard.release_links(root)) as (path, _):
        require(path == application.root)
    host = guard.check_code_tree(guard.SERVER)
    require(guard.__file__ == guard.LIBEXEC + "/privileged-runtime.py")
    with guard.open_sealed(guard.__file__, executable=True) as (_, fd):
        guard_version = guard.file_version(os.fstat(fd))
        installed = guard.sha256(fd)
    require(installed == host.digests[guard.SERVER + "/deploy/scripts/privileged-runtime.py"])
    slots = []
    for slot_id, release in zip((running, nominated), releases, strict=True):
        require(re.fullmatch("[0-9a-f]{64}", slot_id))
        slot = guard.check_code_tree(root + "/updater/slots/" + slot_id)
        require(slot.digests[slot.root + "/envelope.json"] ==
                release.digests[release.root + "/.latex-renderer-updater.json"] == slot_id)
        for tool in ("privileged-runtime.py", "install-github-cli.py"):
            require(slot.root + "/deploy/scripts/" + tool not in slot.digests)
        require(guard._update_guard_refusal(application, rollback, slot, host) is None)
        slots.append(slot)
    node, corepack, version = guard.managed_runtime(app=root, confirmed=True)
    require(version and guard.managed_runtime(app=root) == (node, corepack, version))
    with guard.open_sealed(node, executable=True) as (_, fd):
        digest = guard.sha256(fd)
    guard.select_corepack(corepack, version).tree.revalidate()
    for tree in (*releases, host, *slots):
        tree.revalidate()
    with guard.open_sealed(guard.__file__, executable=True) as (_, fd):
        require(guard.file_version(os.fstat(fd)) == guard_version)
    return dict(node=digest, guardSha256=installed, slots=[os.path.basename(slot.root) for slot in slots],
                guard="compatible")


if __name__ == "__main__":
    if (__file__ != "/home/runner/work/transition/deploy/ci/test-hosts/https_pair_guard.py"
            or len(sys.argv) != 5 or os.geteuid() != 0):
        sys.exit(64)
    installed = runpy.run_path("/usr/local/lib/ingress_evidence.py")["runtime"]()
    print(json.dumps(inspect(installed, "/opt/ci-https-pair", *sys.argv[1:])))
