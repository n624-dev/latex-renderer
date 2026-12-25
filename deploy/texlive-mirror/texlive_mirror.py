#!/usr/bin/env python3
"""Capacity-bounded, immutable TeX Live subset snapshot manager.

The production sync path deliberately delegates TLS to curl and signature
verification to gpgv.  Files are selected from the signed, unmodified tlpdb;
the database itself is never rewritten.
"""

from __future__ import annotations

import argparse
import contextlib
import dataclasses
import datetime as dt
import fcntl
import hashlib
import json
import ipaddress
import math
import os
import re
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import time
import urllib.parse
from pathlib import Path, PurePosixPath
from typing import Any, Iterator


GIB = 1_073_741_824
ID_RE = re.compile(
    r"^tl(?P<year>20\d\d)-(?P<db>[0-9a-f]{16})-(?P<installer>[0-9a-f]{16})-(?P<selection>[0-9a-f]{16})-v(?P<version>[1-9][0-9]*)$"
)
OWNER_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,199}$")
PACKAGE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9+_.-]*$")
REVISION_RE = re.compile(r"^(?:0|[1-9][0-9]{0,15})$")
ARCHES = {"amd64": "x86_64-linux", "arm64": "aarch64-linux"}
STATE_SCHEMA = 1
MIRROR_FORMAT = 3


class MirrorError(RuntimeError):
    exit_code = 1


class ConfigError(MirrorError):
    exit_code = 64


class VerificationError(MirrorError):
    exit_code = 65


class StateError(MirrorError):
    exit_code = 74


class CapacityBlocked(MirrorError):
    exit_code = 75


class TransportError(MirrorError):
    exit_code = 69


class SyncDeadline(MirrorError):
    exit_code = 75


def utcnow() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


def iso(value: dt.datetime) -> str:
    return value.astimezone(dt.timezone.utc).isoformat().replace("+00:00", "Z")


def parse_time(value: str) -> dt.datetime:
    if not isinstance(value, str):
        raise StateError("timestamp must be a string")
    try:
        parsed = dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as error:
        raise StateError(f"invalid timestamp: {value!r}") from error
    if parsed.tzinfo is None:
        raise StateError("timestamp has no timezone")
    return parsed.astimezone(dt.timezone.utc)


def sha512_file(path: Path) -> str:
    digest = hashlib.sha512()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def canonical_json(value: Any) -> bytes:
    return (
        json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
        + "\n"
    ).encode()


def atomic_json(path: Path, value: Any, mode: int = 0o600) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent)
    try:
        os.fchmod(fd, mode)
        with os.fdopen(fd, "wb") as stream:
            stream.write(canonical_json(value))
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
        directory_fd = os.open(path.parent, os.O_DIRECTORY)
        try:
            os.fsync(directory_fd)
        finally:
            os.close(directory_fd)
    except BaseException:
        with contextlib.suppress(FileNotFoundError):
            os.unlink(temporary)
        raise


def read_json(path: Path) -> Any:
    try:
        with path.open("rb") as stream:
            value = json.load(stream)
    except (OSError, ValueError) as error:
        raise StateError(f"cannot safely read {path}: {error}") from error
    return value


@dataclasses.dataclass(frozen=True)
class Config:
    root: Path
    public_base_url: str
    upstream_base_url: str
    active_year: int
    architectures: tuple[str, ...]
    profile: Path
    keyring: Path
    hard_limit: int
    gc_start: int
    gc_target: int
    sync_peak_limit: int
    os_free_min: int
    keep_generations: int
    keep_hours: int
    sync_timeout: int
    reservation_ttl: int
    max_reserved_snapshots: int
    stale_update_hours: int
    metadata_headroom: int
    temp_multiplier_milli: int
    hard_limit_enforcement: str
    notify_command: tuple[str, ...]
    latest_lookback_days: int
    validation_collections: tuple[str, ...]
    ci_job_timeout: int
    sync_enabled: bool
    probe_attempts: int
    probe_retry_delay: int
    probe_connect_timeout: int
    sync_retry_offsets: tuple[int, ...]

    @classmethod
    def load(cls, path: Path) -> "Config":
        raw = read_json(path)
        if not isinstance(raw, dict):
            raise ConfigError("configuration must be a JSON object")

        def integer(name: str, default: int, minimum: int = 0) -> int:
            value = raw.get(name, default)
            if isinstance(value, bool) or not isinstance(value, int) or value < minimum:
                raise ConfigError(f"{name} must be an integer >= {minimum}")
            return value

        def gib(name: str, default: int) -> int:
            return integer(name, default, 1) * GIB

        root = Path(raw.get("root", "/srv/texlive-ci"))
        if not root.is_absolute() or root == Path("/"):
            raise ConfigError("root must be an absolute, non-root path")
        year = integer("active_year", 2026, 2000)
        if year > 2100:
            raise ConfigError("active_year is outside the supported range")
        architectures = tuple(raw.get("architectures", ["amd64"]))
        if (
            not architectures
            or len(set(architectures)) != len(architectures)
            or any(a not in ARCHES for a in architectures)
        ):
            raise ConfigError(
                "architectures must be a unique, non-empty subset of amd64 and arm64"
            )
        hard, start, target, peak = (
            gib("hard_limit_gib", 15),
            gib("gc_start_gib", 11),
            gib("gc_target_gib", 9),
            gib("sync_peak_limit_gib", 14),
        )
        if not target < start < peak < hard:
            raise ConfigError(
                "capacity ordering must be gc_target < gc_start < sync_peak_limit < hard_limit"
            )
        ttl_hours = integer("reservation_ttl_hours", 8, 1)
        if ttl_hours > 8:
            raise ConfigError("reservation_ttl_hours must not exceed 8")
        ttl = ttl_hours * 3600
        sync_timeout = integer("sync_timeout_minutes", 180, 1) * 60
        ci_job_timeout = integer("ci_job_timeout_minutes", 360, 1) * 60
        if ttl <= max(sync_timeout, ci_job_timeout):
            raise ConfigError(
                "reservation TTL must be longer than the sync and CI job timeouts"
            )
        public_url = str(raw.get("public_base_url", ""))
        upstream_url = str(
            raw.get("upstream_base_url", "https://texlive.info/tlnet-archive")
        )
        for name, value in (
            ("public_base_url", public_url),
            ("upstream_base_url", upstream_url),
        ):
            parsed = urllib.parse.urlparse(value)
            if (
                parsed.scheme != "https"
                or not parsed.netloc
                or parsed.query
                or parsed.fragment
            ):
                raise ConfigError(
                    f"{name} must be an https URL without query or fragment"
                )
        notify = raw.get("notify_command", [])
        validation_collections = tuple(
            raw.get(
                "validation_collections",
                ["collection-langenglish", "collection-langjapanese"],
            )
        )
        if not isinstance(notify, list) or not all(
            isinstance(v, str) and v for v in notify
        ):
            raise ConfigError("notify_command must be an argv array")
        if (
            not validation_collections
            or len(set(validation_collections)) != len(validation_collections)
            or any(
                not PACKAGE_RE.fullmatch(v) or not v.startswith("collection-lang")
                for v in validation_collections
            )
        ):
            raise ConfigError(
                "validation_collections must be unique TeX Live language collection names"
            )
        hard_limit_enforcement = raw.get("hard_limit_enforcement", "application")
        if hard_limit_enforcement != "application":
            raise ConfigError(
                "hard_limit_enforcement must be 'application' on this non-invasive VPS setup"
            )
        sync_enabled = raw.get("sync_enabled", False)
        if not isinstance(sync_enabled, bool):
            raise ConfigError("sync_enabled must be boolean")
        latest_lookback_days = integer("latest_lookback_days", 14, 1)
        if latest_lookback_days > 90:
            raise ConfigError("latest_lookback_days must not exceed 90")
        probe_attempts = integer("upstream_probe_attempts", 3, 1)
        probe_retry_delay = integer("upstream_probe_retry_delay_seconds", 2, 1)
        probe_connect_timeout = integer("upstream_connect_timeout_seconds", 10, 1)
        offsets = raw.get("sync_retry_offsets_seconds", [900, 1800])
        if probe_attempts > 5 or probe_retry_delay > 60 or probe_connect_timeout > 60:
            raise ConfigError("upstream probe retry/timeout bounds exceeded")
        if (
            not isinstance(offsets, list)
            or len(offsets) > 2
            or any(type(x) is not int or x <= 0 or x >= sync_timeout for x in offsets)
            or offsets != sorted(set(offsets))
        ):
            raise ConfigError(
                "sync retry offsets must be increasing and within sync timeout"
            )
        return cls(
            root=root,
            public_base_url=public_url.rstrip("/"),
            upstream_base_url=upstream_url.rstrip("/"),
            active_year=year,
            architectures=architectures,
            profile=Path(raw.get("profile", "/etc/texlive-ci/texlive.profile")),
            keyring=Path(raw.get("keyring", "/etc/texlive-ci/texlive.gpg")),
            hard_limit=hard,
            gc_start=start,
            gc_target=target,
            sync_peak_limit=peak,
            os_free_min=gib("os_free_min_gib", 3),
            keep_generations=integer("keep_generations", 3, 1),
            keep_hours=integer("keep_hours", 72, 1),
            sync_timeout=sync_timeout,
            reservation_ttl=ttl,
            max_reserved_snapshots=integer("max_reserved_snapshots", 2, 1),
            stale_update_hours=integer("stale_update_hours", 48, 1),
            metadata_headroom=integer("metadata_headroom_mib", 256, 1) * 1024 * 1024,
            temp_multiplier_milli=integer("temporary_space_percent", 115, 100) * 10,
            hard_limit_enforcement=hard_limit_enforcement,
            notify_command=tuple(notify),
            latest_lookback_days=latest_lookback_days,
            validation_collections=validation_collections,
            ci_job_timeout=ci_job_timeout,
            sync_enabled=sync_enabled,
            probe_attempts=probe_attempts,
            probe_retry_delay=probe_retry_delay,
            probe_connect_timeout=probe_connect_timeout,
            sync_retry_offsets=tuple(offsets),
        )


@contextlib.contextmanager
def locked(
    path: Path, exclusive: bool = True, nonblocking: bool = False
) -> Iterator[None]:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a+b") as stream:
        operation = fcntl.LOCK_EX if exclusive else fcntl.LOCK_SH
        if nonblocking:
            operation |= fcntl.LOCK_NB
        try:
            fcntl.flock(stream, operation)
        except BlockingIOError as error:
            raise MirrorError(f"lock is busy: {path}") from error
        yield


def validate_id(value: Any) -> str:
    if not isinstance(value, str) or not ID_RE.fullmatch(value):
        raise StateError(f"invalid snapshot id: {value!r}")
    return value


def safe_relative_path(value: Any) -> str:
    if not isinstance(value, str) or not value or "\\" in value:
        raise StateError(f"unsafe relative path: {value!r}")
    path = PurePosixPath(value)
    if (
        path.is_absolute()
        or str(path) != value
        or any(part in {"", ".", ".."} for part in path.parts)
    ):
        raise StateError(f"unsafe relative path: {value!r}")
    return value


def validate_manifest_item(item: Any) -> tuple[str, str, int]:
    if not isinstance(item, dict):
        raise StateError("snapshot manifest contains a non-object file")
    relative = safe_relative_path(item.get("path"))
    checksum = item.get("sha512")
    size = item.get("size")
    if not isinstance(checksum, str) or not re.fullmatch(r"[0-9a-f]{128}", checksum):
        raise StateError(f"snapshot manifest checksum is invalid: {relative}")
    if isinstance(size, bool) or not isinstance(size, int) or size < 0:
        raise StateError(f"snapshot manifest size is invalid: {relative}")
    return relative, checksum, size


def validate_manifest_alias(item: Any, file_paths: set[str]) -> tuple[str, str]:
    if not isinstance(item, dict):
        raise StateError("snapshot manifest contains a non-object alias")
    relative = safe_relative_path(item.get("path"))
    target = safe_relative_path(item.get("target"))
    if relative in file_paths or target not in file_paths:
        raise StateError(f"snapshot manifest alias is invalid: {relative}")
    if PurePosixPath(relative).parent != PurePosixPath(target).parent:
        raise StateError(f"snapshot manifest alias crosses directories: {relative}")
    return relative, target


def validate_snapshot_aliases(
    snapshot: Path, manifest: dict[str, Any], file_paths: set[str]
) -> None:
    selection = manifest.get("selection", {})
    format_version = selection.get("format", 0) if isinstance(selection, dict) else 0
    if isinstance(format_version, bool) or not isinstance(format_version, int):
        raise StateError("snapshot manifest format is invalid")
    if (
        isinstance(selection, dict)
        and format_version >= 3
        and "aliases" not in manifest
    ):
        raise StateError("snapshot manifest aliases are missing")
    aliases = manifest.get("aliases", [])
    if not isinstance(aliases, list):
        raise StateError("snapshot manifest aliases are invalid")
    alias_paths: set[str] = set()
    for item in aliases:
        relative, target_relative = validate_manifest_alias(item, file_paths)
        if relative in alias_paths:
            raise StateError(f"duplicate snapshot manifest alias: {relative}")
        alias_paths.add(relative)
        alias = snapshot / "tlnet" / relative
        target = snapshot / "tlnet" / target_relative
        if (
            not alias.is_file()
            or alias.is_symlink()
            or not target.is_file()
            or target.is_symlink()
            or alias.stat().st_dev != target.stat().st_dev
            or alias.stat().st_ino != target.stat().st_ino
        ):
            raise StateError(f"snapshot alias verification failed: {relative}")


def validate_snapshot_payload(snapshot: Path, manifest: dict[str, Any]) -> None:
    items = manifest.get("files")
    if not isinstance(items, list):
        raise StateError("snapshot manifest files are invalid")
    file_paths: set[str] = set()
    for item in items:
        relative, checksum, size = validate_manifest_item(item)
        if relative in file_paths:
            raise StateError(f"duplicate snapshot manifest file: {relative}")
        file_paths.add(relative)
        target = snapshot / "tlnet" / relative
        if (
            not target.is_file()
            or target.is_symlink()
            or target.stat().st_size != size
            or sha512_file(target) != checksum
        ):
            raise StateError(f"snapshot file verification failed: {relative}")
    validate_snapshot_aliases(snapshot, manifest, file_paths)


def release_dates_in(year: int, date: dt.date) -> bool:
    """The archive serves a release until the next one appears in spring of the
    following year. The release itself is read from the signed tlpdb."""
    return date.year in (year, year + 1)


def validate_snapshot_record(snapshot_id: str, record: Any) -> None:
    match = ID_RE.fullmatch(validate_id(snapshot_id))
    if not isinstance(record, dict) or match is None:
        raise StateError(f"invalid snapshot record: {snapshot_id}")
    required = {
        "year",
        "publishedAt",
        "status",
        "canonicalDate",
        "databaseSha512",
        "installerSha512",
    }
    if not required.issubset(record):
        raise StateError(f"snapshot record is incomplete: {snapshot_id}")
    year = record["year"]
    if (
        isinstance(year, bool)
        or not isinstance(year, int)
        or year != int(match["year"])
    ):
        raise StateError(f"snapshot year is inconsistent: {snapshot_id}")
    if not isinstance(record["status"], str) or record["status"] not in {
        "published",
        "deleting",
    }:
        raise StateError(f"snapshot status is invalid: {snapshot_id}")
    parse_time(record["publishedAt"])
    if "lastVerifiedAt" in record:
        if parse_time(record["lastVerifiedAt"]) < parse_time(record["publishedAt"]):
            raise StateError("snapshot verification time precedes publication")
    primary = record["canonicalDate"]
    if not isinstance(primary, str):
        raise StateError(f"snapshot canonical date is invalid: {snapshot_id}")
    if "canonicalDates" not in record:
        record["canonicalDates"] = [primary]
    dates = record["canonicalDates"]
    if (
        not isinstance(dates, list)
        or not dates
        or not all(isinstance(value, str) for value in dates)
    ):
        raise StateError(f"snapshot canonical dates are invalid: {snapshot_id}")
    if len(dates) != len(set(dates)) or primary not in dates:
        raise StateError(f"snapshot canonical dates are invalid: {snapshot_id}")
    for value in dates:
        try:
            date = dt.date.fromisoformat(value)
        except ValueError as error:
            raise StateError(
                f"snapshot canonical date is invalid: {snapshot_id}"
            ) from error
        if not release_dates_in(year, date):
            raise StateError(f"snapshot canonical year is inconsistent: {snapshot_id}")
    for name in ("databaseSha512", "installerSha512"):
        if not isinstance(record[name], str) or not re.fullmatch(
            r"[0-9a-f]{128}", record[name]
        ):
            raise StateError(f"snapshot {name} is invalid: {snapshot_id}")


def validate_internal_protection(run_id: Any, value: Any) -> None:
    if not isinstance(run_id, str) or not re.fullmatch(
        r"[A-Za-z0-9][A-Za-z0-9_.-]{0,199}", run_id
    ):
        raise StateError("internal protection has an invalid run id")
    if not isinstance(value, dict):
        raise StateError(f"internal protection is invalid: {run_id}")
    snapshot_id = value.get("snapshotId")
    validate_id(snapshot_id)
    created = parse_time(value.get("createdAt"))
    expires = parse_time(value.get("expiresAt"))
    if expires <= created:
        raise StateError(f"internal protection expiry is invalid: {run_id}")


def safe_child(parent: Path, name: str) -> Path:
    validate_id(name)
    result = parent / name
    if result.parent != parent or result.is_symlink():
        raise StateError(f"unsafe managed path: {result}")
    return result


def apparent_unique_bytes(root: Path) -> int:
    """Count allocated blocks once per inode; do not follow symlinks/mounts."""
    seen: set[tuple[int, int]] = set()
    total = 0
    root_stat = root.stat()
    for directory, dirs, files in os.walk(root, topdown=True, followlinks=False):
        base = Path(directory)
        kept = []
        for item in dirs:
            path = base / item
            info = path.lstat()
            if stat.S_ISLNK(info.st_mode) or info.st_dev != root_stat.st_dev:
                continue
            kept.append(item)
        dirs[:] = kept
        for item in files:
            path = base / item
            info = path.lstat()
            if not stat.S_ISREG(info.st_mode) or info.st_dev != root_stat.st_dev:
                continue
            identity = (info.st_dev, info.st_ino)
            if identity not in seen:
                seen.add(identity)
                total += info.st_blocks * 512
    return total


def filesystem_metrics(root: Path) -> dict[str, int]:
    usage = shutil.disk_usage(root)
    stats = os.statvfs(root)
    return {
        "managedBytes": apparent_unique_bytes(root),
        "filesystemFreeBytes": usage.free,
        "osFilesystemFreeBytes": shutil.disk_usage("/").free,
        "inodeFree": stats.f_favail,
        "inodeTotal": stats.f_files,
    }


def safe_rmtree(path: Path, expected_device: int) -> None:
    """Remove a managed tree without following links or crossing mounts."""
    info = path.lstat()
    if stat.S_ISLNK(info.st_mode) or info.st_dev != expected_device:
        raise StateError(f"refusing unsafe recursive deletion: {path}")
    if not stat.S_ISDIR(info.st_mode):
        if not stat.S_ISREG(info.st_mode):
            raise StateError(f"refusing special file deletion: {path}")
        path.unlink()
        return
    # Published directories become writable only after their atomic move into
    # private trash. File inode modes (including shared hardlinks) are untouched.
    path.chmod(0o700)
    with os.scandir(path) as entries:
        children = [Path(entry.path) for entry in entries]
    for child in children:
        safe_rmtree(child, expected_device)
    path.rmdir()


def ensure_layout(config: Config) -> None:
    config.root.mkdir(parents=True, exist_ok=True)
    if config.root.is_symlink():
        raise ConfigError("managed root must not be a symlink")
    for name, mode in (
        ("snapshots", 0o755),
        ("staging", 0o700),
        ("trash", 0o700),
        ("state", 0o700),
    ):
        path = config.root / name
        path.mkdir(mode=mode, exist_ok=True)
        if path.is_symlink() or path.stat().st_dev != config.root.stat().st_dev:
            raise ConfigError(
                f"{path} must be a real directory on the managed filesystem"
            )
    (config.root / "state" / "locks").mkdir(mode=0o700, exist_ok=True)
    (config.root / "state" / "reservations").mkdir(mode=0o700, exist_ok=True)


def default_state() -> dict[str, Any]:
    return {
        "schema": STATE_SCHEMA,
        "latest": None,
        "snapshots": {},
        "internalProtections": {},
        "lastEvent": None,
    }


def load_state(config: Config, create: bool = False) -> dict[str, Any]:
    path = config.root / "state" / "state.json"
    if not path.exists() and create:
        for name in ("snapshots", "staging"):
            if any((config.root / name).iterdir()):
                raise StateError(
                    "state is missing while managed data exists; operator recovery is required"
                )
        value = default_state()
        atomic_json(path, value)
        return value
    value = read_json(path)
    if not isinstance(value, dict) or value.get("schema") != STATE_SCHEMA:
        raise StateError("state schema is missing or unsupported")
    if not isinstance(value.get("snapshots"), dict) or not isinstance(
        value.get("internalProtections"), dict
    ):
        raise StateError("state has invalid collections")
    for snapshot_id, record in value["snapshots"].items():
        validate_snapshot_record(snapshot_id, record)
    for run_id, protection in value["internalProtections"].items():
        validate_internal_protection(run_id, protection)
        protected_snapshot = value["snapshots"].get(protection["snapshotId"])
        if not protected_snapshot or protected_snapshot["status"] != "published":
            raise StateError(
                f"internal protection references an unavailable snapshot: {run_id}"
            )
    latest = value.get("latest")
    if latest is not None and latest not in value["snapshots"]:
        raise StateError("latest does not name a known snapshot")
    if latest is not None and value["snapshots"][latest]["status"] != "published":
        raise StateError("latest snapshot is not published")
    active_published = [
        snapshot_id
        for snapshot_id, record in value["snapshots"].items()
        if record["year"] == config.active_year and record["status"] == "published"
    ]
    if active_published and latest not in active_published:
        raise StateError("active year has no valid latest snapshot")
    return value


def save_state(config: Config, value: dict[str, Any]) -> None:
    atomic_json(config.root / "state" / "state.json", value)


def emit_event(
    config: Config,
    state: dict[str, Any],
    kind: str,
    detail: dict[str, Any],
    now: dt.datetime,
) -> None:
    event = {"at": iso(now), "kind": kind, **detail}
    state["lastEvent"] = event
    print(canonical_json(event).decode().rstrip())
    if config.notify_command and kind in {
        "capacity_blocked",
        "verification_failed",
        "gc_failed",
        "stale",
        "upstream_unavailable",
        "sync_failed",
    }:
        notification_file = config.root / "state" / "notification.json"
        previous = None
        if notification_file.exists():
            previous = read_json(notification_file)
        # Notify on state change, then at most once per six hours.
        due = (
            not isinstance(previous, dict)
            or previous.get("kind") != kind
            or (now - parse_time(previous["at"])).total_seconds() >= 21600
        )
        if due:
            subprocess.run(
                [
                    *config.notify_command,
                    kind,
                    json.dumps(detail, separators=(",", ":")),
                ],
                check=False,
                timeout=30,
            )
            atomic_json(notification_file, {"kind": kind, "at": iso(now)})


def reservation_files(config: Config) -> list[Path]:
    directory = config.root / "state" / "reservations"
    return sorted(
        path
        for path in directory.iterdir()
        if path.is_file() and path.suffix == ".json" and not path.is_symlink()
    )


def active_reservations(
    config: Config, now: dt.datetime, purge: bool = True
) -> list[dict[str, Any]]:
    result = []
    for path in reservation_files(config):
        value = read_json(path)
        required = {
            "schema",
            "token",
            "snapshotId",
            "owner",
            "architecture",
            "createdAt",
            "expiresAt",
        }
        if (
            not isinstance(value, dict)
            or not required.issubset(value)
            or value["schema"] != STATE_SCHEMA
        ):
            raise StateError(f"reservation state is corrupt: {path}")
        validate_id(value["snapshotId"])
        if (
            not isinstance(value["token"], str)
            or not re.fullmatch(r"[0-9a-f]{64}", value["token"])
            or path.stem != value["token"]
            or not isinstance(value["architecture"], str)
            or value["architecture"] not in ARCHES
            or not isinstance(value["owner"], str)
            or not OWNER_RE.fullmatch(value["owner"])
            or value["token"]
            != reservation_token(
                value["owner"], value["architecture"], value["snapshotId"]
            )
        ):
            raise StateError(f"reservation state is unsafe: {path}")
        created = parse_time(value["createdAt"])
        expires = parse_time(value["expiresAt"])
        if (
            created > now
            or expires <= created
            or expires > created + dt.timedelta(hours=8)
        ):
            raise StateError(f"reservation timestamps are unsafe: {path}")
        if expires <= now:
            if purge:
                path.unlink()
            continue
        result.append(value)
    return result


def reservation_token(owner: str, architecture: str, snapshot_id: str) -> str:
    return hashlib.sha256(
        f"{owner}\0{architecture}\0{snapshot_id}".encode()
    ).hexdigest()


def reserve(
    config: Config,
    snapshot_id: str | None,
    canonical_date: str | None,
    owner: str,
    architecture: str,
    now: dt.datetime | None = None,
) -> dict[str, Any]:
    if snapshot_id is None and canonical_date is None:
        raise ConfigError("snapshot or canonical date is required")
    if snapshot_id is not None:
        validate_id(snapshot_id)
    if architecture not in config.architectures:
        raise ConfigError(f"architecture is not enabled: {architecture}")
    if not OWNER_RE.fullmatch(owner):
        raise ConfigError("owner contains unsupported characters")
    with locked(config.root / "state" / "locks" / "management.lock"):
        # Another holder of this lock may have stamped a reservation while
        # this call waited. Read the clock only once the lock is held.
        now = now or utcnow()
        state = load_state(config)
        if canonical_date is not None and snapshot_id is None:
            matches = [
                key
                for key, value in state["snapshots"].items()
                if value.get("status") == "published"
                and canonical_date
                in value.get("canonicalDates", [value.get("canonicalDate")])
            ]
            # A format/profile migration can legitimately publish more than one
            # snapshot for the same signed canonical archive. Prefer only the
            # explicitly recorded latest snapshot; never choose another match
            # implicitly. Without that unambiguous pointer, fail closed.
            latest = state.get("latest")
            if latest in matches:
                snapshot_id = latest
            elif len(matches) == 1:
                snapshot_id = matches[0]
            else:
                raise MirrorError(
                    "requested canonical date does not resolve to exactly one published snapshot"
                )
        assert snapshot_id is not None
        entry = state["snapshots"].get(snapshot_id)
        path = safe_child(config.root / "snapshots", snapshot_id)
        if not entry or entry.get("status") != "published" or not path.is_dir():
            raise MirrorError("requested snapshot is not reservable")
        if canonical_date is not None and canonical_date not in entry.get(
            "canonicalDates", [entry["canonicalDate"]]
        ):
            raise MirrorError("requested snapshot does not match the canonical date")
        manifest = read_json(path / ".snapshot.json")
        selection = manifest.get("selection")
        architectures = (
            selection.get("architectures") if isinstance(selection, dict) else None
        )
        if (
            not isinstance(selection, dict)
            or not isinstance(architectures, list)
            or not all(isinstance(value, str) for value in architectures)
            or architecture not in architectures
        ):
            raise MirrorError("requested snapshot does not contain the architecture")
        items = manifest.get("files")
        if not isinstance(items, list):
            raise StateError("snapshot manifest files are invalid")
        file_paths = {validate_manifest_item(item)[0] for item in items}
        if len(file_paths) != len(items):
            raise StateError("snapshot manifest contains duplicate files")
        validate_snapshot_aliases(path, manifest, file_paths)
        reservations = active_reservations(config, now)
        token = reservation_token(owner, architecture, snapshot_id)
        target = config.root / "state" / "reservations" / f"{token}.json"
        existing = next(
            (value for value in reservations if value["token"] == token), None
        )
        if existing:
            # Duplicate acquisition is idempotent and never extends the original TTL.
            # A checksum-identical snapshot may represent several verified dates.
            # Return the requested, resolved date without rewriting the lease or
            # the immutable snapshot's original publication identity.
            return (
                {**existing, "canonicalDate": canonical_date}
                if canonical_date is not None
                else existing
            )
        distinct = {value["snapshotId"] for value in reservations}
        if (
            snapshot_id not in distinct
            and len(distinct) >= config.max_reserved_snapshots
        ):
            raise CapacityBlocked(
                "maximum number of concurrently reserved snapshots reached"
            )
        value = {
            "schema": STATE_SCHEMA,
            "token": token,
            "snapshotId": snapshot_id,
            "owner": owner,
            "architecture": architecture,
            "createdAt": iso(now),
            "expiresAt": iso(now + dt.timedelta(seconds=config.reservation_ttl)),
            "url": f"{config.public_base_url}/snapshots/{snapshot_id}/tlnet",
            "canonicalDate": canonical_date or entry["canonicalDate"],
            "databaseSha512": entry["databaseSha512"],
            "installerSha512": entry["installerSha512"],
        }
        atomic_json(target, value)
        return value


def release(config: Config, token: str, owner: str) -> bool:
    if not re.fullmatch(r"[0-9a-f]{64}", token) or not OWNER_RE.fullmatch(owner):
        raise ConfigError("invalid reservation token or owner")
    with locked(config.root / "state" / "locks" / "management.lock"):
        path = config.root / "state" / "reservations" / f"{token}.json"
        if not path.exists():
            return False
        value = read_json(path)
        if value.get("owner") != owner or value.get("token") != token:
            raise MirrorError("reservation is not owned by caller")
        path.unlink()
        return True


@dataclasses.dataclass
class Package:
    name: str
    revision: str
    depends: list[str]
    checksum: str | None
    size: int | None
    doc_checksum: str | None
    doc_size: int | None
    src_checksum: str | None
    src_size: int | None


def parse_tlpdb(text: str) -> dict[str, Package]:
    packages: dict[str, Package] = {}
    for stanza in text.split("\n\n"):
        fields: dict[str, list[str]] = {}
        for line in stanza.splitlines():
            if not line or line[0].isspace():
                continue
            key, _, value = line.partition(" ")
            fields.setdefault(key, []).append(value)
        if "name" not in fields:
            continue
        name = fields["name"][0]
        if not PACKAGE_RE.fullmatch(name):
            raise VerificationError(f"unsafe package name in tlpdb: {name!r}")

        def one(key: str) -> str | None:
            values = fields.get(key, [])
            if len(values) > 1:
                raise VerificationError(f"duplicate {key} for {name}")
            return values[0] if values else None

        def number(key: str) -> int | None:
            value = one(key)
            if value is None:
                return None
            if not value.isdigit() or int(value) <= 0:
                raise VerificationError(f"invalid {key} for {name}")
            return int(value)

        if name in packages:
            raise VerificationError(f"duplicate package in tlpdb: {name}")
        revision = one("revision")
        has_archive = (
            one("containerchecksum") is not None or one("containersize") is not None
        )
        if has_archive and revision is None:
            raise VerificationError(f"archive package has no revision: {name}")
        revision = revision or "0"
        if not REVISION_RE.fullmatch(revision):
            raise VerificationError(f"invalid revision for {name}")
        packages[name] = Package(
            name,
            revision,
            fields.get("depend", []),
            one("containerchecksum"),
            number("containersize"),
            one("doccontainerchecksum"),
            number("doccontainersize"),
            one("srccontainerchecksum"),
            number("srccontainersize"),
        )
    return packages


def profile_roots(profile: Path, configured_arches: tuple[str, ...]) -> list[str]:
    roots: list[str] = []
    declared_arches: set[str] = set()
    for raw in profile.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        parts = line.split()
        if len(parts) == 2 and parts[1] == "1":
            if parts[0].startswith("binary_"):
                declared_arches.add(parts[0][7:])
            elif parts[0].startswith(("collection-", "scheme-")):
                roots.append(parts[0])
        if (
            parts
            and parts[0] in {"tlpdbopt_install_docfiles", "tlpdbopt_install_srcfiles"}
            and parts[-1] != "0"
        ):
            raise ConfigError("mirror profile must keep doc/src installation disabled")
    expected = {ARCHES[value] for value in configured_arches}
    if declared_arches != expected:
        raise ConfigError(
            f"profile architectures {sorted(declared_arches)} do not match configured architectures {sorted(expected)}"
        )
    if not roots:
        raise ConfigError("profile contains no collection roots")
    return roots


def dependency_closure(
    packages: dict[str, Package], roots: list[str], architectures: tuple[str, ...]
) -> set[str]:
    result: set[str] = set()
    queue: list[tuple[str, str | None]] = [(root, None) for root in roots]
    arch_names = [ARCHES[value] for value in architectures]
    while queue:
        name, inherited_arch = queue.pop()
        if name.endswith(".ARCH"):
            # Match TLPDB::expand_dependencies: .ARCH is conditional. Some
            # packages (e.g. texworks) only ship a Windows binary.
            for arch in [inherited_arch] if inherited_arch else arch_names:
                candidate = name[:-5] + f".{arch}"
                if candidate in packages:
                    queue.append((candidate, arch))
            continue
        if name.endswith(".windows"):
            continue  # Neither supported mirror architecture is Windows.
        if name.startswith("setting_available_architectures:") or name.startswith(
            "setting_available_architectures/"
        ):
            continue
        if ">=" in name:
            name = name.split(">=", 1)[0].strip()
        if name in result:
            continue
        package = packages.get(name)
        if package is None:
            # Virtual dependencies in 00texlive.config are settings, not archives.
            if "/" in name:
                continue
            raise VerificationError(f"dependency is absent from signed tlpdb: {name}")
        result.add(name)
        for dependency in package.depends:
            queue.append((dependency, inherited_arch))
    return result


def package_files(
    packages: dict[str, Package], selected: set[str]
) -> list[dict[str, Any]]:
    result = []
    for name in sorted(selected):
        package = packages[name]
        if package.checksum is None and package.size is None:
            continue
        if (
            not package.checksum
            or not re.fullmatch(r"[0-9a-fA-F]{128}", package.checksum)
            or package.size is None
            or not isinstance(package.revision, str)
            or not REVISION_RE.fullmatch(package.revision)
        ):
            raise VerificationError(f"package has unknown size/checksum: {name}")
        result.append(
            {
                "path": f"archive/{name}.r{package.revision}.tar.xz",
                "sha512": package.checksum.lower(),
                "size": package.size,
            }
        )
    return result


def package_aliases(
    packages: dict[str, Package], selected: set[str], files: list[dict[str, Any]]
) -> list[dict[str, str]]:
    file_paths = {item["path"] for item in files}
    aliases: list[dict[str, str]] = []
    alias_paths: set[str] = set()
    for name in sorted(selected):
        package = packages[name]
        if package.checksum is None and package.size is None:
            continue
        target = safe_relative_path(f"archive/{name}.r{package.revision}.tar.xz")
        relative = safe_relative_path(f"archive/{name}.tar.xz")
        if (
            target not in file_paths
            or relative in file_paths
            or relative in alias_paths
        ):
            raise VerificationError(f"invalid package archive alias: {name}")
        aliases.append({"path": relative, "target": target})
        alias_paths.add(relative)
    return aliases


def curl_download(
    url: str,
    destination: Path,
    expected_size: int | None = None,
    max_size: int | None = None,
) -> None:
    if expected_size is not None and max_size is None:
        max_size = expected_size
    if max_size is not None and max_size <= 0:
        raise VerificationError(f"download size budget exhausted for {url}")
    destination.parent.mkdir(parents=True, exist_ok=True)
    partial = destination.with_name(destination.name + ".partial")
    partial.unlink(missing_ok=True)
    command = [
        "curl",
        "--fail",
        "--location",
        "--retry",
        "3",
        "--retry-delay",
        "2",
        "--silent",
        "--show-error",
        "--connect-timeout",
        "15",
        "--max-time",
        "1800",
        "--proto",
        "=https",
        "--tlsv1.2",
    ]
    if max_size is not None:
        command.extend(["--max-filesize", str(max_size)])
    command.extend(["--output", "-", url])
    process = subprocess.Popen(command, stdout=subprocess.PIPE)
    actual_size = 0
    assert process.stdout is not None
    try:
        with partial.open("wb") as output:
            while block := process.stdout.read(1024 * 1024):
                if max_size is not None and actual_size + len(block) > max_size:
                    process.kill()
                    process.wait()
                    raise VerificationError(f"download exceeds size budget for {url}")
                output.write(block)
                actual_size += len(block)
        code = process.wait()
        if code in {6, 7, 28, 52, 55, 56}:
            raise TransportError("upstream file transfer failed temporarily")
        if code != 0:
            raise VerificationError(f"download failed for {url}")
        if expected_size is not None and actual_size != expected_size:
            raise VerificationError(f"download size mismatch for {url}")
        os.replace(partial, destination)
    except BaseException:
        if process.poll() is None:
            process.kill()
            process.wait()
        partial.unlink(missing_ok=True)
        raise


def bounded_xz_decompress(path: Path, max_output_size: int) -> bytes:
    if max_output_size <= 0:
        raise VerificationError("metadata decompression budget is exhausted")
    process = subprocess.Popen(
        ["xz", f"--memlimit-decompress={max_output_size}", "-dc", str(path)],
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
    )
    output = bytearray()
    assert process.stdout is not None
    try:
        while block := process.stdout.read(1024 * 1024):
            if len(output) + len(block) > max_output_size:
                process.kill()
                process.wait()
                raise VerificationError("uncompressed tlpdb exceeds metadata budget")
            output.extend(block)
        if process.wait() != 0:
            raise VerificationError("cannot decompress signed tlpdb")
    except BaseException:
        if process.poll() is None:
            process.kill()
            process.wait()
        raise
    return bytes(output)


def verified_metadata(
    config: Config, canonical_date: str, staging_tlnet: Path
) -> tuple[bytes, str, str, str]:
    if not re.fullmatch(
        r"20\d\d-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12][0-9]|3[01])", canonical_date
    ):
        raise ConfigError("canonical date must be YYYY-MM-DD")
    try:
        date = dt.date.fromisoformat(canonical_date)
    except ValueError as error:
        raise ConfigError("canonical date is not a real calendar date") from error
    if not release_dates_in(config.active_year, date):
        raise ConfigError("canonical date must belong to active_year or the next year")
    upstream = f"{config.upstream_base_url}/{date.year:04d}/{date.month:02d}/{date.day:02d}/tlnet"
    names = [
        "install-tl-unx.tar.gz",
        "install-tl-unx.tar.gz.sha512",
        "install-tl-unx.tar.gz.sha512.asc",
        "tlpkg/texlive.tlpdb.xz",
        "tlpkg/texlive.tlpdb.sha512",
        "tlpkg/texlive.tlpdb.sha512.asc",
    ]
    metadata_bytes = 0
    for name in names:
        remaining = config.metadata_headroom - metadata_bytes
        curl_download(f"{upstream}/{name}", staging_tlnet / name, max_size=remaining)
        metadata_bytes += (staging_tlnet / name).stat().st_size
    subprocess.run(
        [
            "gpgv",
            "--keyring",
            str(config.keyring),
            str(staging_tlnet / "install-tl-unx.tar.gz.sha512.asc"),
            str(staging_tlnet / "install-tl-unx.tar.gz.sha512"),
        ],
        check=True,
    )
    subprocess.run(
        [
            "gpgv",
            "--keyring",
            str(config.keyring),
            str(staging_tlnet / "tlpkg/texlive.tlpdb.sha512.asc"),
            str(staging_tlnet / "tlpkg/texlive.tlpdb.sha512"),
        ],
        check=True,
    )
    installer_line = (
        (staging_tlnet / "install-tl-unx.tar.gz.sha512")
        .read_text()
        .splitlines()[0]
        .split()
    )
    db_line = (
        (staging_tlnet / "tlpkg/texlive.tlpdb.sha512")
        .read_text()
        .splitlines()[0]
        .split()
    )
    if len(installer_line) < 2 or len(db_line) < 2:
        raise VerificationError("signed checksum file is malformed")
    installer_hash, db_hash = installer_line[0].lower(), db_line[0].lower()
    if sha512_file(staging_tlnet / "install-tl-unx.tar.gz") != installer_hash:
        raise VerificationError("installer checksum mismatch")
    uncompressed = bounded_xz_decompress(
        staging_tlnet / "tlpkg/texlive.tlpdb.xz",
        config.metadata_headroom - metadata_bytes,
    )
    if hashlib.sha512(uncompressed).hexdigest() != db_hash:
        raise VerificationError("signed tlpdb checksum mismatch")
    packages = parse_tlpdb(uncompressed.decode("utf-8"))
    config_package = packages.get("00texlive.config")
    if (
        not config_package
        or f"release/{config.active_year}" not in config_package.depends
    ):
        raise VerificationError("signed tlpdb release does not match active_year")
    return uncompressed, db_hash, installer_hash, upstream


def storage_guard_ready(config: Config) -> None:
    if config.hard_limit_enforcement != "application":
        raise ConfigError("unsupported hard-limit enforcement mode")
    metrics = filesystem_metrics(config.root)
    if metrics["managedBytes"] >= config.hard_limit:
        raise CapacityBlocked("managed usage has reached the application hard limit")
    if metrics["osFilesystemFreeBytes"] < config.os_free_min:
        raise CapacityBlocked(
            "OS filesystem free space is below the configured minimum"
        )


def existing_checksum_index(
    config: Config, state: dict[str, Any]
) -> dict[tuple[str, int], Path]:
    index: dict[tuple[str, int], Path] = {}
    source_id = state.get("latest")
    selected_records = (
        [(source_id, state["snapshots"].get(source_id))] if source_id else []
    )
    for snapshot_id, record in selected_records:
        if record is None:
            continue
        if record.get("status") != "published":
            continue
        manifest_path = (
            safe_child(config.root / "snapshots", snapshot_id) / ".snapshot.json"
        )
        manifest = read_json(manifest_path)
        items = manifest.get("files")
        if not isinstance(items, list):
            raise StateError(f"snapshot manifest files are invalid: {snapshot_id}")
        for item in items:
            relative, checksum, size = validate_manifest_item(item)
            candidate = (
                safe_child(config.root / "snapshots", snapshot_id) / "tlnet" / relative
            )
            if candidate.is_file() and not candidate.is_symlink():
                index[(checksum, size)] = candidate
    return index


def estimate_peak(
    metrics: dict[str, int],
    files: list[dict[str, Any]],
    index: dict[tuple[str, int], Path],
    headroom: int,
    temp_milli: int,
) -> tuple[int, int]:
    new_bytes = sum(
        item["size"] for item in files if (item["sha512"], item["size"]) not in index
    )
    temporary = (new_bytes * temp_milli + 999) // 1000
    return metrics["managedBytes"] + new_bytes + temporary + headroom, new_bytes


def capacity_allows(
    config: Config, metrics: dict[str, int], peak: int, file_count: int
) -> bool:
    additional = peak - metrics["managedBytes"]
    return (
        peak <= config.sync_peak_limit
        and metrics["filesystemFreeBytes"] - additional >= config.os_free_min
        and metrics["osFilesystemFreeBytes"] >= config.os_free_min
        and metrics["inodeFree"] > file_count * 2 + 100
    )


def protect(
    config: Config,
    state: dict[str, Any],
    snapshot_id: str,
    run_id: str,
    now: dt.datetime,
) -> None:
    state["internalProtections"][run_id] = {
        "snapshotId": snapshot_id,
        "createdAt": iso(now),
        "expiresAt": iso(now + dt.timedelta(seconds=config.sync_timeout + 900)),
    }


def protected_ids(config: Config, state: dict[str, Any], now: dt.datetime) -> set[str]:
    reservations = active_reservations(config, now)
    protected: set[str] = set()
    for value in reservations:
        record = state["snapshots"].get(value["snapshotId"])
        if not record or record["status"] != "published":
            raise StateError("reservation references an unavailable snapshot")
        protected.add(value["snapshotId"])
    latest = state.get("latest")
    if latest:
        latest_record = state["snapshots"].get(latest)
        if (
            latest_record
            and latest_record.get("year") == config.active_year
            and latest_record.get("status") == "published"
        ):
            protected.add(latest)
    expired = []
    for run_id, value in state["internalProtections"].items():
        if parse_time(value["expiresAt"]) > now:
            protected.add(value["snapshotId"])
        else:
            expired.append(run_id)
    for run_id in expired:
        del state["internalProtections"][run_id]
    return protected


def publish_latest_metadata(config: Config, state: dict[str, Any]) -> None:
    """Rewrite only the small pointer, never payloads, reservations or GC state.

    A verified alias date can be newer than immutable publishedAt. It selects
    the canonical archive identity, not a fabricated snapshot generation.
    Caller must hold the management lock.
    """
    latest = state.get("latest")
    if latest is None:
        (config.root / "latest.json").unlink(missing_ok=True)
        return
    record = state["snapshots"].get(latest)
    if not record or record.get("status") != "published":
        raise StateError("latest snapshot is not healthy")
    validate_snapshot_record(latest, record)
    path = safe_child(config.root / "snapshots", latest)
    if path.is_symlink() or not path.is_dir():
        raise StateError("latest snapshot directory is unavailable")
    atomic_json(
        config.root / "latest.json",
        {
            "schemaVersion": 1,
            "snapshotId": latest,
            "url": f"{config.public_base_url}/snapshots/{latest}/tlnet",
            "publishedAt": record["publishedAt"],
            "canonicalDate": max(record.get("canonicalDates", [record["canonicalDate"]])),
            "installerSha512": record["installerSha512"],
            "databaseSha512": record["databaseSha512"],
        },
        0o644,
    )


def reconcile_state(config: Config, state: dict[str, Any]) -> None:
    snapshot_root = config.root / "snapshots"
    disk_ids: set[str] = set()
    for path in snapshot_root.iterdir():
        if path.is_symlink() or not path.is_dir():
            raise StateError(f"unsafe snapshot entry: {path}")
        snapshot_id = validate_id(path.name)
        disk_ids.add(snapshot_id)
        if snapshot_id not in state["snapshots"]:
            manifest = read_json(path / ".snapshot.json")
            if (
                manifest.get("snapshotId") != snapshot_id
                or manifest.get("schema") != STATE_SCHEMA
            ):
                raise StateError(
                    f"orphan snapshot has no valid completion manifest: {snapshot_id}"
                )
            try:
                validate_snapshot_payload(path, manifest)
            except StateError as error:
                raise StateError(
                    f"orphan snapshot verification failed: {snapshot_id}"
                ) from error
            recovered_record = {
                "year": manifest["year"],
                "publishedAt": manifest["publishedAt"],
                "status": "published",
                "canonicalDate": manifest["canonicalDate"],
                "canonicalDates": [manifest["canonicalDate"]],
                "databaseSha512": manifest["databaseSha512"],
                "installerSha512": manifest["installerSha512"],
            }
            validate_snapshot_record(snapshot_id, recovered_record)
            state["snapshots"][snapshot_id] = recovered_record
            path.chmod(0o555)
    for snapshot_id, record in list(state["snapshots"].items()):
        if record.get("status") == "deleting" and snapshot_id not in disk_ids:
            del state["snapshots"][snapshot_id]
        elif record.get("status") == "deleting" and snapshot_id in disk_ids:
            # Crash before the snapshots->trash rename: restore visibility and
            # let a fresh locked GC decision choose it again.
            (snapshot_root / snapshot_id).chmod(0o555)
            record["status"] = "published"
        elif record.get("status") == "published" and snapshot_id not in disk_ids:
            raise StateError(f"published snapshot is missing: {snapshot_id}")
    # First publication can stop after its completed-directory rename but
    # before state is committed. Only verified, adopted payloads may restore
    # the missing active-year pointer; never replace an existing valid latest.
    active_published = [
        snapshot_id
        for snapshot_id, record in state["snapshots"].items()
        if record["year"] == config.active_year and record["status"] == "published"
    ]
    if active_published and state.get("latest") not in active_published:
        state["latest"] = max(
            active_published,
            key=lambda snapshot_id: (
                parse_time(state["snapshots"][snapshot_id]["publishedAt"]),
                snapshot_id,
            ),
        )
    publish_latest_metadata(config, state)


def delete_candidates(
    config: Config, state: dict[str, Any], now: dt.datetime, pressure: bool
) -> list[str]:
    protected = protected_ids(config, state, now)
    published = [
        (snapshot_id, value)
        for snapshot_id, value in state["snapshots"].items()
        if value.get("status") == "published"
    ]
    published.sort(key=lambda pair: parse_time(pair[1]["publishedAt"]), reverse=True)
    keep_recent = {
        snapshot_id for snapshot_id, _ in published[: config.keep_generations]
    }
    cutoff = now - dt.timedelta(hours=config.keep_hours)
    normal = []
    pressure_extra = []
    for snapshot_id, value in reversed(published):
        if snapshot_id in protected:
            continue
        too_old = parse_time(value["publishedAt"]) < cutoff
        outside_count = snapshot_id not in keep_recent
        if too_old or outside_count:
            normal.append(snapshot_id)
        elif pressure:
            pressure_extra.append(snapshot_id)
    return normal + pressure_extra


def drain_trash(config: Config) -> int:
    count = 0
    root_device = config.root.stat().st_dev
    for path in sorted((config.root / "trash").iterdir()):
        info = path.lstat()
        base_name = path.name.split(".", 1)[0]
        safe_name = bool(
            ID_RE.fullmatch(base_name)
            or re.fullmatch(r"staging-[A-Za-z0-9][A-Za-z0-9_.-]{0,199}", base_name)
        )
        if stat.S_ISLNK(info.st_mode) or info.st_dev != root_device or not safe_name:
            raise StateError(f"unsafe trash entry: {path}")
        if path.is_dir():
            safe_rmtree(path, root_device)
        else:
            path.unlink()
        count += 1
    return count


def recover_staging(config: Config, state: dict[str, Any], now: dt.datetime) -> int:
    protected_runs = {
        key
        for key, value in state["internalProtections"].items()
        if parse_time(value["expiresAt"]) > now
    }
    count = 0
    root_device = config.root.stat().st_dev
    for path in sorted((config.root / "staging").iterdir()):
        info = path.lstat()
        if (
            stat.S_ISLNK(info.st_mode)
            or info.st_dev != root_device
            or not path.is_dir()
        ):
            raise StateError(f"unsafe staging entry: {path}")
        marker = path / ".operation.json"
        if not marker.is_file() or marker.is_symlink():
            raise StateError(
                f"untrusted staging entry requires operator review: {path}"
            )
        operation = read_json(marker)
        if operation.get("runId") in protected_runs:
            continue
        if parse_time(operation["deadline"]) > now:
            continue
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,199}", path.name):
            raise StateError(f"unsafe staging name: {path}")
        destination = (
            config.root / "trash" / f"staging-{path.name}.{int(now.timestamp())}"
        )
        os.replace(path, destination)
        count += 1
    return count


def sync_is_running(config: Config) -> bool:
    try:
        with locked(config.root / "state" / "locks" / "sync.lock", nonblocking=True):
            return False
    except MirrorError:
        return True


def gc(
    config: Config, now: dt.datetime | None = None, reserve_bytes: int = 0
) -> dict[str, Any]:
    ensure_layout(config)
    # Serialize trash walkers, not reservations. A sync may hold sync.lock
    # before entering here; the reverse sync-lock probe is always nonblocking.
    with locked(config.root / "state" / "locks" / "gc.lock"):
        return _gc_locked(config, now, reserve_bytes)


def _gc_locked(
    config: Config, fixed_now: dt.datetime | None, reserve_bytes: int
) -> dict[str, Any]:
    before = filesystem_metrics(config.root)
    moved: list[str] = []
    with locked(config.root / "state" / "locks" / "management.lock"):
        # Reservations are stamped under this lock. Unless the caller fixed
        # the time, read the clock each time the lock is taken so state that
        # was written while waiting or draining is never ahead of it.
        now = fixed_now or utcnow()
        state = load_state(config, create=True)
        reconcile_state(config, state)
        latest = state.get("latest")
        if latest and now - parse_time(
            state["snapshots"][latest].get(
                "lastVerifiedAt", state["snapshots"][latest]["publishedAt"]
            )
        ) >= dt.timedelta(hours=config.stale_update_hours):
            emit_event(
                config,
                state,
                "stale",
                {
                    "snapshotId": latest,
                    "publishedAt": state["snapshots"][latest]["publishedAt"],
                },
                now,
            )
        # A deadline alone is not evidence that a process is gone. systemd may
        # still be delivering its timeout signal, so never reap staging while
        # the process-level sync lock is held.
        if not sync_is_running(config):
            recover_staging(config, state, now)
        save_state(config, state)
    # Reclaim existing trash and abandoned staging before selecting snapshots.
    # A rename alone frees no blocks. Always drain outside the management lock.
    trash_count = drain_trash(config)
    current = filesystem_metrics(config.root)
    pressure = (
        before["managedBytes"] >= config.gc_start
        or before["managedBytes"] + reserve_bytes > config.sync_peak_limit
    )
    while True:
        pressure = pressure or (
            current["managedBytes"] >= config.gc_start
            or current["managedBytes"] + reserve_bytes > config.sync_peak_limit
        )
        with locked(config.root / "state" / "locks" / "management.lock"):
            # Reservations and internal protections may change while deletion
            # runs. Reload and decide atomically with every rename.
            now = fixed_now or utcnow()
            state = load_state(config)
            reconcile_state(config, state)
            candidates = delete_candidates(config, state, now, False)
            if not candidates:
                if not pressure or (
                    current["managedBytes"] <= config.gc_target
                    and current["managedBytes"] + reserve_bytes
                    <= config.sync_peak_limit
                ):
                    break
                candidates = delete_candidates(config, state, now, True)
            if not candidates:
                break
            snapshot_id = candidates[0]
            source = safe_child(config.root / "snapshots", snapshot_id)
            if not source.exists():
                raise StateError(
                    f"published snapshot directory is missing: {snapshot_id}"
                )
            destination = (
                config.root / "trash" / f"{snapshot_id}.{int(now.timestamp())}"
            )
            state["snapshots"][snapshot_id]["status"] = "deleting"
            deleting_latest = state.get("latest") == snapshot_id
            if deleting_latest:
                state["latest"] = None
            save_state(config, state)
            # Moving a directory between parents updates its '..' entry and
            # therefore requires write permission on the directory itself.
            # It is already non-reservable under the management lock; make only
            # the snapshot root private/writable, never its immutable contents.
            source.chmod(0o700)
            os.replace(source, destination)
            if deleting_latest:
                (config.root / "latest.json").unlink(missing_ok=True)
            del state["snapshots"][snapshot_id]
            moved.append(snapshot_id)
            save_state(config, state)
        trash_count += drain_trash(config)
        # Use observed allocation/free space, never the removed tree's size.
        current = filesystem_metrics(config.root)
    after = filesystem_metrics(config.root)
    result = {
        "deletedSnapshots": moved,
        "trashEntries": trash_count,
        "before": before,
        "after": after,
        "freedBytes": max(0, before["managedBytes"] - after["managedBytes"]),
    }
    return result


def make_snapshot_id(
    year: int, db_hash: str, installer_hash: str, selection: dict[str, Any]
) -> str:
    selection_hash = hashlib.sha512(canonical_json(selection)).hexdigest()
    return f"tl{year}-{db_hash[:16]}-{installer_hash[:16]}-{selection_hash[:16]}-v{MIRROR_FORMAT}"


def probe_archive(config: Config, candidate: dt.date) -> bool:
    url = f"{config.upstream_base_url}/{candidate.year:04d}/{candidate.month:02d}/{candidate.day:02d}/tlnet/install-tl-unx.tar.gz.sha512"
    for attempt in range(1, config.probe_attempts + 1):
        try:
            result = subprocess.run(
                [
                    "curl",
                    "--disable",
                    "--fail",
                    "--location",
                    "--silent",
                    "--connect-timeout",
                    str(config.probe_connect_timeout),
                    "--max-time",
                    "60",
                    "--max-filesize",
                    "4096",
                    "--proto",
                    "=https",
                    "--proto-redir",
                    "=https",
                    "--output",
                    os.devnull,
                    "--write-out",
                    "%{json}",
                    url,
                ],
                check=False,
                capture_output=True,
                text=True,
                timeout=65,
            )
        except subprocess.TimeoutExpired:
            result = subprocess.CompletedProcess([], 28, '{"http_code":0}')
        try:
            data = json.loads(result.stdout)
            if not isinstance(data, dict):
                raise ValueError("invalid metrics")
            status = data.get("http_code", 0)
            if type(status) is not int or not 0 <= status <= 599:
                raise ValueError("invalid HTTP status")
            remote = data.get("remote_ip", "")
            if not isinstance(remote, str):
                raise ValueError("invalid remote address")
            if remote:
                remote = str(ipaddress.ip_address(remote))
            timings = {}
            for key in (
                "time_namelookup",
                "time_connect",
                "time_appconnect",
                "time_total",
            ):
                value = data.get(key)
                if value is not None and (
                    type(value) not in (int, float)
                    or not math.isfinite(value)
                    or value < 0
                ):
                    raise ValueError("invalid timing")
                timings[key] = value
        except (ValueError, TypeError) as error:
            raise VerificationError(
                "invalid upstream connection diagnostics"
            ) from error
        # Never log the URL, response body, curl stderr or the full JSON object.
        print(
            canonical_json(
                {
                    "kind": "upstream_probe",
                    "at": iso(utcnow()),
                    "canonicalDate": candidate.isoformat(),
                    "attempt": attempt,
                    "curlExit": result.returncode,
                    "httpStatus": status,
                    "remoteIp": remote,
                    **timings,
                }
            )
            .decode()
            .rstrip(),
            flush=True,
        )
        if result.returncode == 0 and status == 200:
            return True
        if result.returncode == 22 and status in {404, 410}:
            return False
        transient = result.returncode in {6, 7, 28, 52, 55, 56} or (
            result.returncode == 22 and status in {408, 429, 500, 502, 503, 504}
        )
        if not transient:
            raise VerificationError(
                f"upstream probe rejected (curl={result.returncode}, HTTP={status})"
            )
        if attempt < config.probe_attempts:
            time.sleep(config.probe_retry_delay)
    raise TransportError("upstream archive probe exhausted bounded retries")


def resolve_latest_date(config: Config, now: dt.datetime) -> str:
    if not release_dates_in(config.active_year, now.date()):
        raise ConfigError(
            "latest resolution is disabled outside active_year and the next year"
        )
    for offset in range(config.latest_lookback_days):
        candidate = now.date() - dt.timedelta(days=offset)
        if probe_archive(config, candidate):
            return candidate.isoformat()
    raise VerificationError(
        "no canonical archive is available within the configured lookback"
    )


def sync(
    config: Config, canonical_date: str, now: dt.datetime | None = None
) -> dict[str, Any]:
    if not config.sync_enabled:
        raise ConfigError("sync is disabled in configuration")
    ensure_layout(config)
    storage_guard_ready(config)
    anchor = now or utcnow()
    selected = None if canonical_date == "latest" else canonical_date
    deadline = time.monotonic() + config.sync_timeout
    first_failure = None
    # Keep one retry cycle per host, but release the inner sync lock during
    # backoff so periodic GC can reclaim interrupted staging safely.
    with locked(config.root / "state" / "locks" / "cycle.lock", nonblocking=True):
        for cycle in range(len(config.sync_retry_offsets) + 1):
            if time.monotonic() >= deadline:
                raise SyncDeadline("sync retry cycle deadline reached")
            try:
                gc(config, now, config.metadata_headroom)
                if selected is None:
                    selected = resolve_latest_date(config, anchor)
                return _sync_attempt(config, selected, now)
            except (TransportError, VerificationError, SyncDeadline) as error:
                with locked(config.root / "state" / "locks" / "management.lock"):
                    state = load_state(config)
                    emit_event(
                        config,
                        state,
                        "upstream_unavailable"
                        if isinstance(error, TransportError)
                        else "sync_failed"
                        if isinstance(error, SyncDeadline)
                        else "verification_failed",
                        {"error": str(error), "cycle": cycle + 1},
                        utcnow(),
                    )
                    save_state(config, state)
                if not isinstance(error, TransportError) or cycle == len(
                    config.sync_retry_offsets
                ):
                    raise
                if first_failure is None:
                    first_failure = time.monotonic()
                target = first_failure + config.sync_retry_offsets[cycle]
                if target >= deadline:
                    raise SyncDeadline(
                        "no time remains for delayed sync retry"
                    ) from error
                delay = max(0, target - time.monotonic())
                print(
                    canonical_json(
                        {
                            "kind": "sync_retry_scheduled",
                            "at": iso(utcnow()),
                            "nextCycle": cycle + 2,
                            "delaySeconds": delay,
                            "canonicalDate": selected,
                            "anchorDate": anchor.date().isoformat(),
                        }
                    )
                    .decode()
                    .rstrip(),
                    flush=True,
                )
                time.sleep(delay)
    raise AssertionError("unreachable retry cycle")


@contextlib.contextmanager
def sync_deadline(seconds: int) -> Iterator[None]:
    def expired(signum: int, frame: Any) -> None:
        raise SyncDeadline("overall sync execution deadline reached")

    previous = signal.signal(signal.SIGALRM, expired)
    signal.setitimer(signal.ITIMER_REAL, seconds)
    try:
        yield
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, previous)


def _sync_attempt(
    config: Config, canonical_date: str, now: dt.datetime | None = None
) -> dict[str, Any]:
    if not config.sync_enabled:
        raise ConfigError("sync is disabled in configuration")
    # The start time is for operation accounting only. Reservations can be
    # created while this attempt runs, so each collection pass reads the clock
    # itself unless the caller fixed the time.
    fixed_now = now
    now = now or utcnow()
    ensure_layout(config)
    storage_guard_ready(config)
    sync_lock = config.root / "state" / "locks" / "sync.lock"
    with locked(sync_lock, nonblocking=True):
        gc(config, fixed_now, config.metadata_headroom)
        metrics = filesystem_metrics(config.root)
        metadata_peak = metrics["managedBytes"] + config.metadata_headroom
        if not capacity_allows(config, metrics, metadata_peak, 16):
            error = CapacityBlocked(
                "metadata working space does not fit within safe capacity"
            )
            with locked(config.root / "state" / "locks" / "management.lock"):
                state = load_state(config)
                emit_event(
                    config, state, "capacity_blocked", {"error": str(error)}, now
                )
                save_state(config, state)
            raise error
        run_id = f"sync-{int(now.timestamp())}-{os.getpid()}"
        staging = config.root / "staging" / run_id
        staging.mkdir(mode=0o700)
        atomic_json(
            staging / ".operation.json",
            {
                "runId": run_id,
                "startedAt": iso(now),
                "deadline": iso(now + dt.timedelta(seconds=config.sync_timeout)),
            },
        )
        try:
            tlpdb, db_hash, installer_hash, upstream = verified_metadata(
                config, canonical_date, staging / "tlnet"
            )
            # install-tl fetches the uncompressed database and validates it
            # against the signed checksum, whose filename is texlive.tlpdb.
            # Preserve the upstream .xz and also publish this verified form.
            plain_tlpdb = staging / "tlnet" / "tlpkg" / "texlive.tlpdb"
            plain_tlpdb.write_bytes(tlpdb)
            packages = parse_tlpdb(tlpdb.decode())
            roots = profile_roots(config.profile, config.architectures) + list(
                config.validation_collections
            )
            selected = dependency_closure(packages, roots, config.architectures)
            files = package_files(packages, selected)
            aliases = package_aliases(packages, selected, files)
            # Metadata files are part of the manifest and are verified again below.
            for relative in [
                "install-tl-unx.tar.gz",
                "install-tl-unx.tar.gz.sha512",
                "install-tl-unx.tar.gz.sha512.asc",
                "tlpkg/texlive.tlpdb",
                "tlpkg/texlive.tlpdb.xz",
                "tlpkg/texlive.tlpdb.sha512",
                "tlpkg/texlive.tlpdb.sha512.asc",
            ]:
                path = staging / "tlnet" / relative
                files.append(
                    {
                        "path": relative,
                        "sha512": sha512_file(path),
                        "size": path.stat().st_size,
                    }
                )
            selection = {
                "architectures": list(config.architectures),
                "profileSha512": sha512_file(config.profile),
                "validationCollections": list(config.validation_collections),
                "packages": sorted(selected),
                "format": MIRROR_FORMAT,
            }
            snapshot_id = make_snapshot_id(
                config.active_year, db_hash, installer_hash, selection
            )
            unchanged = False
            with locked(config.root / "state" / "locks" / "management.lock"):
                state = load_state(config)
                existing = state["snapshots"].get(snapshot_id)
                if (
                    existing
                    and existing.get("status") == "published"
                    and safe_child(config.root / "snapshots", snapshot_id).is_dir()
                ):
                    # Protect before hashing, but do not hold the reservation
                    # management lock during potentially large payload reads.
                    protect(config, state, snapshot_id, run_id, now)
                    save_state(config, state)
                    unchanged = True
                else:
                    source_id = state.get("latest")
                    if source_id:
                        protect(config, state, source_id, run_id, now)
                    save_state(config, state)
                    index = existing_checksum_index(config, state)
            if unchanged:
                snapshot = safe_child(config.root / "snapshots", snapshot_id)
                manifest = read_json(snapshot / ".snapshot.json")
                if (
                    manifest.get("snapshotId") != snapshot_id
                    or manifest.get("databaseSha512") != db_hash
                    or manifest.get("installerSha512") != installer_hash
                    or manifest.get("selection") != selection
                ):
                    raise VerificationError("existing snapshot identity differs")
                try:
                    validate_snapshot_payload(snapshot, manifest)
                    stored = {item["path"]: item for item in manifest["files"]}
                    # Bind package checksums back to the freshly verified
                    # upstream DB, not only a locally stored manifest. Retain
                    # older valid signature/compression representations.
                    for item in files:
                        if item["path"].startswith("archive/") or item["path"] in {
                            "install-tl-unx.tar.gz",
                            "tlpkg/texlive.tlpdb",
                        }:
                            if stored.get(item["path"]) != item:
                                raise StateError("stored package identity differs")
                    if manifest.get("aliases", []) != sorted(
                        aliases, key=lambda item: item["path"]
                    ):
                        raise StateError("stored package aliases differ")
                except StateError as error:
                    raise VerificationError(
                        "existing snapshot payload is invalid"
                    ) from error
                with locked(config.root / "state" / "locks" / "management.lock"):
                    state = load_state(config)
                    existing = state["snapshots"].get(snapshot_id)
                    if not existing or existing["status"] != "published":
                        raise StateError("verified snapshot became unavailable")
                    dates = existing.setdefault(
                        "canonicalDates", [existing["canonicalDate"]]
                    )
                    if canonical_date not in dates:
                        dates.append(canonical_date)
                        dates.sort()
                    existing["lastVerifiedAt"] = iso(now)
                    state["latest"] = snapshot_id
                    state["internalProtections"].pop(run_id, None)
                    emit_event(
                        config, state, "sync_unchanged", {"snapshotId": snapshot_id}, now
                    )
                    save_state(config, state)
                    publish_latest_metadata(config, state)
                safe_rmtree(staging, config.root.stat().st_dev)
                gc(config, fixed_now)
                return {
                    "status": "unchanged",
                    "snapshotId": snapshot_id,
                    "url": f"{config.public_base_url}/snapshots/{snapshot_id}/tlnet",
                }
            metrics = filesystem_metrics(config.root)
            peak, new_bytes = estimate_peak(
                metrics,
                files,
                index,
                config.metadata_headroom,
                config.temp_multiplier_milli,
            )
            if not capacity_allows(config, metrics, peak, len(files) + len(aliases)):
                gc(config, fixed_now, peak - metrics["managedBytes"])
                metrics = filesystem_metrics(config.root)
                with locked(config.root / "state" / "locks" / "management.lock"):
                    state = load_state(config)
                    index = existing_checksum_index(config, state)
                peak, new_bytes = estimate_peak(
                    metrics,
                    files,
                    index,
                    config.metadata_headroom,
                    config.temp_multiplier_milli,
                )
                if not capacity_allows(
                    config, metrics, peak, len(files) + len(aliases)
                ):
                    raise CapacityBlocked(
                        f"estimated peak {peak} exceeds safe capacity"
                    )
            for item in files:
                target = staging / "tlnet" / item["path"]
                if target.exists():
                    continue
                source = index.get((item["sha512"], item["size"]))
                if source and sha512_file(source) == item["sha512"]:
                    target.parent.mkdir(parents=True, exist_ok=True)
                    os.link(source, target)
                else:
                    curl_download(f"{upstream}/{item['path']}", target, item["size"])
                if sha512_file(target) != item["sha512"]:
                    raise VerificationError(f"checksum mismatch: {item['path']}")
            for item in files:
                target = staging / "tlnet" / item["path"]
                if (
                    not target.is_file()
                    or target.is_symlink()
                    or target.stat().st_size != item["size"]
                    or sha512_file(target) != item["sha512"]
                ):
                    raise VerificationError(
                        f"final verification failed: {item['path']}"
                    )
            # install-tl requests stable archive names while the signed tlpdb
            # identifies revisioned objects. Hardlink aliases preserve both
            # names without another copy and cannot escape the snapshot tree.
            file_paths = {item["path"] for item in files}
            for item in aliases:
                relative, target_relative = validate_manifest_alias(item, file_paths)
                target = staging / "tlnet" / target_relative
                alias = staging / "tlnet" / relative
                if target.stat().st_nlink == 1:
                    target.chmod(0o444)
                alias.parent.mkdir(parents=True, exist_ok=True)
                os.link(target, alias)
                if (
                    alias.is_symlink()
                    or alias.stat().st_dev != target.stat().st_dev
                    or alias.stat().st_ino != target.stat().st_ino
                ):
                    raise VerificationError(f"alias verification failed: {relative}")
            # Re-read actual allocation and OS free space immediately before
            # publication; estimates are admission controls, not proof.
            storage_guard_ready(config)
            manifest = {
                "schema": STATE_SCHEMA,
                "snapshotId": snapshot_id,
                "year": config.active_year,
                "canonicalDate": canonical_date,
                "upstream": upstream,
                "databaseSha512": db_hash,
                "installerSha512": installer_hash,
                "selection": selection,
                "files": sorted(files, key=lambda item: item["path"]),
                "aliases": sorted(aliases, key=lambda item: item["path"]),
                "publishedAt": iso(now),
            }
            atomic_json(staging / ".snapshot.json", manifest, 0o444)
            # Freeze only newly-created inodes. Existing linked files already
            # belong to an immutable snapshot and must not be chmod/chown/touched.
            for directory, dirs, names in os.walk(
                staging, topdown=False, followlinks=False
            ):
                for name in names:
                    path = Path(directory) / name
                    if path.is_symlink():
                        raise VerificationError(
                            f"symlink in completed snapshot: {path}"
                        )
                    if path.stat().st_nlink == 1:
                        path.chmod(0o444)
                for name in dirs:
                    (Path(directory) / name).chmod(0o555)
            # Keep the unpublished root private and writable so rename can
            # update its '..' entry. Children and files are already frozen.
            staging.chmod(0o700)
            destination = safe_child(config.root / "snapshots", snapshot_id)
            with locked(config.root / "state" / "locks" / "management.lock"):
                state = load_state(config)
                if destination.exists() or snapshot_id in state["snapshots"]:
                    raise StateError("snapshot appeared concurrently")
                os.replace(staging, destination)
                destination.chmod(0o555)
                state["snapshots"][snapshot_id] = {
                    "year": config.active_year,
                    "publishedAt": iso(now),
                    "lastVerifiedAt": iso(now),
                    "status": "published",
                    "canonicalDate": canonical_date,
                    "canonicalDates": [canonical_date],
                    "databaseSha512": db_hash,
                    "installerSha512": installer_hash,
                }
                state["latest"] = snapshot_id
                state["internalProtections"].pop(run_id, None)
                emit_event(
                    config,
                    state,
                    "sync_success",
                    {
                        "snapshotId": snapshot_id,
                        "newBytesEstimated": new_bytes,
                        "estimatedPeakBytes": peak,
                    },
                    now,
                )
                save_state(config, state)
                publish_latest_metadata(config, state)
            collected = gc(config, fixed_now)
            return {
                "status": "published",
                "snapshotId": snapshot_id,
                "url": f"{config.public_base_url}/snapshots/{snapshot_id}/tlnet",
                "estimatedPeakBytes": peak,
                "managedBytesBeforeGc": collected["before"]["managedBytes"],
                "managedBytesAfterGc": collected["after"]["managedBytes"],
            }
        except BaseException as error:
            with contextlib.suppress(Exception):
                with locked(config.root / "state" / "locks" / "management.lock"):
                    state = load_state(config)
                    state["internalProtections"].pop(run_id, None)
                    kind = (
                        "capacity_blocked"
                        if isinstance(error, CapacityBlocked)
                        else "upstream_unavailable"
                        if isinstance(error, TransportError)
                        else "verification_failed"
                        if isinstance(error, VerificationError)
                        else "sync_failed"
                    )
                    emit_event(config, state, kind, {"error": str(error)}, utcnow())
                    save_state(config, state)
            if staging.exists():
                safe_rmtree(staging, config.root.stat().st_dev)
            raise


def status(config: Config) -> dict[str, Any]:
    ensure_layout(config)
    with locked(config.root / "state" / "locks" / "management.lock", exclusive=False):
        state = load_state(config, create=True)
        reservations = active_reservations(config, utcnow(), purge=False)
        return {
            "latest": state["latest"],
            "snapshots": state["snapshots"],
            "reservations": reservations,
            "metrics": filesystem_metrics(config.root),
            "lastEvent": state.get("lastEvent"),
        }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--config", type=Path, default=Path("/etc/texlive-ci/config.json")
    )
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("validate-config")
    sync_parser = sub.add_parser("sync")
    sync_parser.add_argument("--date", required=True)
    sub.add_parser("gc")
    sub.add_parser("refresh-metadata")
    reserve_parser = sub.add_parser("reserve")
    reserve_parser.add_argument("--snapshot")
    reserve_parser.add_argument("--canonical-date")
    reserve_parser.add_argument("--owner", required=True)
    reserve_parser.add_argument("--architecture", required=True, choices=sorted(ARCHES))
    release_parser = sub.add_parser("release")
    release_parser.add_argument("--token", required=True)
    release_parser.add_argument("--owner", required=True)
    sub.add_parser("status")
    args = parser.parse_args(argv)
    try:
        config = Config.load(args.config)
        if args.command == "validate-config":
            ensure_layout(config)
            storage_guard_ready(config)
            result: Any = {"valid": True}
        elif args.command == "sync":
            with sync_deadline(config.sync_timeout):
                result = sync(config, args.date)
        elif args.command == "gc":
            result = gc(config)
        elif args.command == "refresh-metadata":
            with locked(config.root / "state" / "locks" / "management.lock"):
                state = load_state(config)
                publish_latest_metadata(config, state)
                result = {"refreshed": True, "snapshotId": state["latest"]}
        elif args.command == "reserve":
            result = reserve(
                config,
                args.snapshot,
                args.canonical_date,
                args.owner,
                args.architecture,
            )
        elif args.command == "release":
            result = {"released": release(config, args.token, args.owner)}
        else:
            result = status(config)
        print(json.dumps(result, sort_keys=True))
        return 0
    except MirrorError as error:
        print(f"texlive-mirror: {error}", file=sys.stderr)
        return error.exit_code
    except (OSError, subprocess.SubprocessError) as error:
        print(f"texlive-mirror: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
