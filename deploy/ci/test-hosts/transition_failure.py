"""Collect a bounded failure record inside the disposable systemd guest."""
import json
from pathlib import Path
import re
import subprocess
import sys


def output(*args):
    try:
        return subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                              timeout=5, text=True, errors="replace").stdout
    except (OSError, subprocess.TimeoutExpired):
        return ""


def redact(line):
    line = re.sub(r"/home/.*", "[home]", line)
    line = re.sub(r"(?i)(?:authorization|bearer|token|password|secret|api[-_]?key|gh[pousr]_|github_pat_).*",
                  "[redacted]", line)
    return re.sub(r"[A-Za-z0-9_+=/-]{32,}", "[redacted]", line)[:320]


def collect(stage, status):
    marker = Path("/run/transition-stage")
    if stage in ("pause", "apply", "recovered") and marker.is_file():
        detail = marker.read_text().strip()
        if re.fullmatch("[a-z-]{1,48}", detail):
            stage += "/" + detail
    record = dict(phase="failed", stage=stage, status=status, units=[], journal=[])
    units = output("systemctl", "show", "--all", "--no-pager",
                   "--property=Id,ActiveState,SubState,Result,ExecMainStatus",
                   "latex-renderer-*", "stage0-prepare.service", "stage0-record.service")
    for block in units.strip().split("\n\n"):
        fields = dict(line.split("=", 1) for line in block.splitlines() if "=" in line)
        if fields.get("Id", "").startswith(("latex-renderer-", "stage0-")):
            record["units"].append(fields)
    record["units"].sort(key=lambda fields: fields.get("ActiveState") != "failed")
    lines = output("journalctl", "-b", "--no-pager", "-o", "short-monotonic", "-n", "40",
                   "-u", "latex-renderer-*", "-u", "stage0-prepare.service", "-u", "stage0-record.service")
    record["journal"] = [redact(line) for line in lines.splitlines()[-40:]]
    # Reserve space for both the most recent messages and failed units.
    while len(json.dumps(record["units"])) > 8192:
        record["units"].pop()
    while len(json.dumps(record)) > 16383:
        record["journal"].pop(0)
    return json.dumps(record, separators=(",", ":"))


if __name__ == "__main__":
    print(collect(sys.argv[1], int(sys.argv[2])))
