"""Observe one fresh boot without holding up the installed completion timer."""
import json
import os
import select
import subprocess
import sys
import time

LISTENER = "latex-renderer-ingress.service"
TIMER = "latex-renderer-ingress-completion.timer"
SERVICE = "latex-renderer-ingress-completion.service"
NODE = ["/usr/local/bin/node", "--use-system-ca", "--input-type=module", "-e",
        'import {resumeRecovery} from "./deploy/ci/test-hosts/https-recovery-guest.mjs"; await resumeRecovery()']


def require(value):
    if not value:
        raise ValueError("Missing early recovery sample")


def query(*args):
    return subprocess.run(args, check=True, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, timeout=1, text=True).stdout.strip()


def show(unit, field):
    return query("/usr/bin/systemctl", "show", unit, "--property=" + field, "--value")


def untriggered():
    jobs = query("/usr/bin/systemctl", "list-jobs", "--no-legend", "--no-pager", "--full")
    require(SERVICE not in jobs.split())
    require(show(SERVICE, "ExecMainStartTimestampMonotonic") == "0")
    require(show(TIMER, "SubState") == "waiting")
    require(show(TIMER, "LastTriggerUSecMonotonic") == "0")


def deadline():
    # Use the manager's monotonic deadline. The kernel clock spans restarts.
    value = json.loads(query("/usr/bin/busctl", "--system", "--json=short", "get-property",
                             "org.freedesktop.systemd1",
                             "/org/freedesktop/systemd1/unit/latex_2drenderer_2dingress_2dcompletion_2etimer",
                             "org.freedesktop.systemd1.Timer", "NextElapseUSecMonotonic"))
    require(value["type"] == "t" and type(value["data"]) is int)
    due = value["data"] / 1_000_000
    require(time.monotonic() < due <= time.monotonic() + 15)
    return due


def watch():
    end = time.monotonic() + 15
    while time.monotonic() < end:
        try:
            if (show(LISTENER, "SubState") == "running" and
                    show("stage0-record.service", "ActiveState") == "active"):
                break
        except subprocess.CalledProcessError:
            # The system bus may still be starting. Never retry the sample.
            pass
        time.sleep(.05)
    else:
        raise ValueError("Listener unavailable")
    untriggered()
    # Reserve a second for lock release on failure, even if Node blocks in
    # a synchronous system command. No second attempt at the locked sample.
    cutoff = min(end, deadline()) - 1
    require(time.monotonic() < cutoff)
    with subprocess.Popen(NODE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as child:
        try:
            ready, _, _ = select.select([child.stdout], [], [], max(0, cutoff - time.monotonic()))
            require(ready and os.read(child.stdout.fileno(), 1) == b"S" and time.monotonic() < cutoff)
            untriggered()
            # The sample marker follows release of the mutation lock. The
            # guest now waits for scheduled_result and verifies fresh sockets.
            result = child.stdout.read(4097)
            require(len(result) <= 4096 and child.wait(timeout=5) == 0)
        finally:
            if child.poll() is None:
                child.kill()
    record = json.loads(result)
    require(result == (json.dumps(record, separators=(",", ":")) + "\n").encode())
    require("beforeTimer" not in record)
    print(json.dumps(dict(record, beforeTimer=True), separators=(",", ":")))


if __name__ == "__main__":
    try:
        watch()
    except Exception:
        sys.exit("Restricted HTTPS recovery observation failed")
