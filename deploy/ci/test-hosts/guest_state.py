#!/usr/bin/python3 -IBS
import argparse
from pathlib import Path
import uuid


FIXTURE = "/usr/local/lib/stage0-host-state.py"
RUNTIME = "run/stage0-host"
JOURNAL = "var/lib/stage0-host/units"
PERSISTENT = ("opt", "etc", "var/lib")
BOOT_ORDER = "prepare\nrecord\n"


def install(root):
    systemd = root / "etc/systemd/system"
    for unit, description, dependencies, install_section in (
        ("prepare", "Prepare test host state", "", ""),
        (
            "record",
            "Record test host startup",
            "Requires=stage0-prepare.service\nAfter=stage0-prepare.service\n",
            "\n[Install]\nWantedBy=multi-user.target\n",
        ),
    ):
        (systemd / f"stage0-{unit}.service").write_text(
            f"[Unit]\nDescription={description}\n{dependencies}\n"
            "[Service]\nType=oneshot\nRemainAfterExit=yes\n"
            "UnsetEnvironment=LD_PRELOAD LD_LIBRARY_PATH LD_AUDIT LD_DEBUG LD_DEBUG_OUTPUT LD_BIND_NOW LD_BIND_NOT LD_DYNAMIC_WEAK LD_HWCAP_MASK LD_ORIGIN_PATH LD_PROFILE LD_SHOW_AUXV LD_TRACE_LOADED_OBJECTS LD_USE_LOAD_BIAS GLIBC_TUNABLES GCONV_PATH MALLOC_CHECK_ MALLOC_PERTURB_ MALLOC_TRACE MALLOC_ARENA_MAX MALLOC_ARENA_TEST MALLOC_MMAP_MAX_ MALLOC_MMAP_THRESHOLD_ MALLOC_TOP_PAD_ MALLOC_TRIM_THRESHOLD_ BASH_ENV ENV PYTHONHOME PYTHONPATH PYTHONSTARTUP PYTHONUSERBASE PYTHONINSPECT PYTHONWARNINGS PYTHONBREAKPOINT PYTHONPLATLIBDIR PYTHONPYCACHEPREFIX NODE_OPTIONS NODE_PATH\n"
            f"ExecStart=/usr/bin/python3 -I -B -S {FIXTURE} {unit}\n{install_section}",
            encoding="utf-8",
        )


def record_unit(root, unit):
    prepared = root / RUNTIME / "prepared"
    if unit == "prepare":
        if (prepared.parent / "marker").exists() or prepared.exists():
            raise ValueError("The prepare unit requires clean state in /run.")
        prepared.parent.mkdir(parents=True, exist_ok=True)
        prepared.touch(exist_ok=False)
    elif unit == "record" and not prepared.is_file():
        raise ValueError("The prepare unit must run before the record unit.")

    journal = root / JOURNAL
    journal.parent.mkdir(parents=True, exist_ok=True)
    with journal.open("a", encoding="utf-8") as stream:
        stream.write(f"{unit}\n")


def seed(root):
    marker = uuid.uuid4().hex
    for directory in (*PERSISTENT, "run"):
        path = root / directory / "stage0-host/marker"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(marker, encoding="utf-8")
    return marker


def verify(root, marker, *, restarted):
    if (root / "proc/1/comm").read_text(encoding="utf-8").strip() != "systemd":
        raise ValueError("The test host requires systemd as PID 1.")

    if (root / JOURNAL).read_text(encoding="utf-8") != BOOT_ORDER * (2 if restarted else 1):
        raise ValueError("Each boot must run the prepare and record units once, in order.")

    if not (root / RUNTIME / "prepared").is_file():
        raise ValueError("The test host requires a prepared file in /run.")

    runtime_marker = root / RUNTIME / "marker"
    if restarted:
        if runtime_marker.exists():
            raise ValueError("The previous boot's marker survived in /run.")
    elif runtime_marker.read_text(encoding="utf-8") != marker:
        raise ValueError("The initial boot marker in /run does not match.")

    for directory in PERSISTENT:
        path = root / directory / "stage0-host/marker"
        if path.read_text(encoding="utf-8") != marker:
            raise ValueError(f"Persistent data in /{directory} does not match.")


def main():
    parser = argparse.ArgumentParser(description="Check systemd test host state.")
    subcommands = parser.add_subparsers(dest="command", required=True)
    for command in ("install", "prepare", "record", "seed"):
        subcommands.add_parser(command)
    for command in ("verify-first", "verify-second"):
        subcommands.add_parser(command).add_argument("marker")
    args = parser.parse_args()

    root = Path("/")
    try:
        if args.command == "install":
            install(root)
        elif args.command in ("prepare", "record"):
            record_unit(root, args.command)
        elif args.command == "seed":
            print(seed(root))
        else:
            verify(root, args.marker, restarted=args.command == "verify-second")
    except (OSError, ValueError) as error:
        parser.exit(1, f"Test host check failed: {error}\n")


if __name__ == "__main__":
    main()
