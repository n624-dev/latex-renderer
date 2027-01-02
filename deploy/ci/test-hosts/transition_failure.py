"""Collect a bounded failure record inside the disposable systemd guest."""
import json
from pathlib import Path
import re
import subprocess
import sys


# This collector is streamed to the guest in isolation. Never copy a
# property value, child diagnostic or arbitrary observer label into stage.
EXPIRY_STAGES = ("ingress-expired-retained", "ingress-expired-boot", "ingress-expired-wait", "ingress-expired-stopped")
INGRESS_STAGE = re.compile(
    r"ingress-(?:fixture|lock|preflight|seed|listener|access|helper|stopped|retained|expired-(?:before|after|runtime|completion|accepted)"
    r"|ledger(?:-(?:read|format|deleting|previous|rank|link|current))?"
    r"|selection|profile|rollback-refusal|current-pair|candidate(?:-after)?|online-(?:pending|boot|result|after)"
    r"|(?:timer|service|observer)-(?:fragment|dropins|stale|loaded|bytes)"
    r"|(?:timer|service)-(?:prepare|live)-(?:query|stale|invalid)"
    r"|(?:timer|service)-(?:manual|requires|wants|before)"
    r"|timer-(?:link|elapsed|trigger|read|order)"
    r"|service-(?:user|group|protectsystem|nonewprivileges|readwritepaths|refusal)"
    r"|observer(?:-(?:runtime|cat|profile|create|reload|inactive|start|access|result|record))?"
    r"|(?:before|after)-(?:user|group|protectsystem|protecthome|readwritepaths|privatenetwork|privatetmp"
    r"|protectproc|procsubset|capabilityboundingset|nonewprivileges)"
    r"|access-(?:guest|imports|lock|idle|configuration|runtime|modules|account|service|exec-start|interface|workers"
    r"|cgroup|signals|io|tcp|file|compare-service|compare-sample|final-idle|release))"
)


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
    if stage in ("pause", "apply", "recovered", "ingress-online", "ingress-expiry") and marker.is_file():
        detail = marker.read_text().strip()
        if detail.startswith("ingress-") or stage in ("ingress-online", "ingress-expiry"):
            if INGRESS_STAGE.fullmatch(detail) or (stage == "ingress-expiry" and detail in EXPIRY_STAGES):
                stage += "/" + detail
        elif re.fullmatch("[a-z-]{1,48}", detail):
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


def logs(root=Path("/var/lib"), limit=24_000):
    """Return the newest render and TeX Runtime logs within one shared limit."""
    images = root / "latex-renderer-image-manager"
    found = [*(root / "latex-renderer/storage/jobs").glob("*/outputs/*/compile.log"),
             *(images / "operations").glob("*.log")]
    found.sort(key=lambda path: path.stat().st_mtime, reverse=True)
    text = ""
    try:
        state = json.loads((images / "state.json").read_text())
        current = state.get("current") or {}
        text = json.dumps(dict(desired=state["desired"]["languages"], languages=current.get("languages"),
                               base=current.get("baseRef"))) + "\n"
    except (OSError, ValueError, KeyError):
        pass
    for path in found[:4]:
        with path.open("rb") as source:
            source.seek(max(0, path.stat().st_size - 8_000))
            lines = source.read().decode(errors="replace").splitlines()
        text += "==> " + path.name + "\n" + "\n".join(map(redact, lines)) + "\n"
    return text[:limit]


if __name__ == "__main__":
    if sys.argv[1:] == ["ingress-stage"]:
        # Runner-side validation only. Never inspect the host or print input.
        sys.exit(0 if INGRESS_STAGE.fullmatch(sys.stdin.read(65)) else 1)
    print(logs() if sys.argv[1] == "logs" else collect(sys.argv[1], int(sys.argv[2])))
