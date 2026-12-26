"""One bounded HTTP request on a systemd-owned Unix connection; no daemon."""
import datetime
import json
import math
import socket
import sqlite3
import struct
import subprocess
import os
import stat
from pathlib import Path

DB = "/var/lib/latex-renderer/renderer.sqlite3"
WORKER_RUNTIME = "/run/latex-renderer-worker-health"
WORKER_DEMAND = Path(__file__).with_name("worker-demand-queries.json")


def worker_has_demand(db, now, include_maintenance=True):
    definitions = json.loads(WORKER_DEMAND.read_text(encoding="utf8"))
    for item in definitions:
        if item["kind"] == "maintenance" and not include_maintenance:
            continue
        table = item["optionalTable"]
        if table is not None and db.execute(
                "SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?", (table,)).fetchone() is None:
            continue
        query = item["query"]
        params = (now,) if "?" in query else ()
        if db.execute(query, params).fetchone() is not None:
            return True
    return False


def service_states(*extra):
    names = ["api", "worker", *extra]
    if os.environ.get("DEPLOYMENT_MODE") == "standalone":
        names.append("standalone-gateway")
    units = [f"latex-renderer-{name}.{kind}" for name in names
             for kind in ("service", "socket")]
    result = subprocess.run(["/usr/bin/systemctl", "show", "--no-pager",
                             "--property=Id,LoadState,ActiveState,SubState,Result,MainPID", *units],
                            check=True, capture_output=True, timeout=3, text=True,
                            env={"PATH": "/usr/bin:/bin", "LANG": "C.UTF-8"})
    if len(result.stdout) > 16384:
        raise ValueError("Unbounded service status")
    records = {}
    for block in result.stdout.strip().split("\n\n"):
        values = dict(line.split("=", 1) for line in block.splitlines() if "=" in line)
        records[values["Id"]] = values
    if set(records) != set(units):
        raise ValueError("Incomplete service status")
    return records


def role_state(records, name):
    service = records[f"latex-renderer-{name}.service"]
    listener = records[f"latex-renderer-{name}.socket"]
    if service.get("LoadState") != "loaded":
        return "unavailable"
    result = service.get("Result")
    if service.get("ActiveState") == "failed" or (result and result != "success"):
        return "service_failed"
    if result != "success" or listener.get("ActiveState") == "failed":
        return "unavailable"
    if service.get("ActiveState") == "active":
        return "running"
    if (service.get("ActiveState") == "inactive" and
            listener.get("ActiveState") == "active" and listener.get("SubState") == "listening"):
        return "idle"
    return "unavailable"


def read_worker_health(path=WORKER_RUNTIME + "/state.json"):
    parent = os.stat(os.path.dirname(path))
    if os.path.realpath(os.path.dirname(path)) != os.path.dirname(path) or parent.st_mode & 0o022:
        raise ValueError("Unsafe Worker health directory")
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_size > 4096 or info.st_nlink != 1 or info.st_uid != parent.st_uid or info.st_mode & 0o022:
            raise ValueError("Unsafe Worker health record")
        return json.loads(os.read(fd, 4097))
    finally:
        os.close(fd)


def open_database(database):
    # SQLite is opened read-only. Its legitimate WAL/SHM bookkeeping may
    # need creation after the last writer checkpoints and closes.
    db = sqlite3.connect(Path(database).as_uri() + "?mode=ro", uri=True, timeout=.1)
    db.execute("PRAGMA cache_size=-256")
    return db


def setting(db, key, fallback):
    row = db.execute("SELECT value_json FROM system_settings WHERE key=?", (key,)).fetchone()
    return json.loads(row[0]) if row else fallback


def snapshot(database=DB, states=service_states, health=read_worker_health):
    now = datetime.datetime.now(datetime.timezone.utc)
    value = {"api": False, "rendering": False, "worker": "unavailable",
             "checkedAt": now.isoformat().replace("+00:00", "Z")}
    try:
        records = states()
        api = role_state(records, "api") in ("running", "idle")
        if os.environ.get("DEPLOYMENT_MODE") == "standalone":
            api = api and role_state(records, "standalone-gateway") in ("running", "idle")
        value["api"] = api
        worker = role_state(records, "worker")
        if worker == "service_failed":
            value["workerReason"] = worker
            return value
        db = open_database(database)
        try:
            mode = setting(db, "worker_mode", "running")
            if mode not in ("running", "paused", "draining"):
                raise ValueError("Invalid Worker mode")
            if worker == "idle":
                if worker_has_demand(
                        db, now.isoformat(timespec="milliseconds").replace("+00:00", "Z"),
                        include_maintenance=False):
                    value["workerReason"] = "activation_wait"
                else:
                    value["worker"] = "idle" if mode == "running" else mode
                    value["rendering"] = mode == "running"
            elif worker == "running":
                heartbeat = health()
                age = (now - datetime.datetime.fromisoformat(heartbeat["at"])).total_seconds()
                pid = heartbeat.get("pid")
                if (-1 <= age <= 30 and heartbeat.get("stopping") is False and
                        type(pid) is int and pid > 1 and
                        str(pid) == records["latex-renderer-worker.service"].get("MainPID")):
                    output = heartbeat.get("output")
                    if mode == "running" and isinstance(output, dict):
                        verification = output.get("lastVerification")
                        if (output.get("backend") == "unavailable" or
                                (isinstance(verification, dict) and verification.get("result") == "failed")):
                            value["workerReason"] = "output_unavailable"
                            return value
                    value["worker"] = mode
                    value["rendering"] = mode == "running"
        finally:
            db.close()
    except (ValueError, KeyError, TypeError, OSError, sqlite3.Error, subprocess.SubprocessError):
        value["rendering"] = False
        value["worker"] = "unavailable"
        value.pop("workerReason", None)
    return value


# Values from stored records are only passed on when they are in these sets.
RESOURCE_REASONS = ("memory_low", "memory_pressure", "io_pressure",
                    "metrics_unavailable", "storage_low", "storage_unavailable")
JOB_RESULTS = ("succeeded", "failed", "timeout", "canceled", "rejected")
READ_ERRORS = (ValueError, KeyError, TypeError, AttributeError, OSError,
               sqlite3.Error, subprocess.SubprocessError)


def age_seconds(value, now):
    return (now - datetime.datetime.fromisoformat(value)).total_seconds()


def current_admission(db, now):
    """The last stored resource measurement, or None unless it is current.
    Keep the limit in sync with admissionFreshMs in host-resources.mjs."""
    value = setting(db, "worker_admission", None)
    if value is None or not 0 <= age_seconds(value["checkedAt"], now) <= 90:
        return None
    return value if isinstance(value["reasons"], list) else None


def unit_state(records, name):
    if records is None:
        return "unknown"
    state = role_state(records, name)
    service = records[f"latex-renderer-{name}.service"]
    if state == "service_failed" or records[f"latex-renderer-{name}.socket"].get("ActiveState") == "failed":
        return "failed"
    if state != "unavailable" or service.get("LoadState") != "loaded":
        return state
    return {"activating": "starting", "reloading": "starting",
            "inactive": "stopped", "deactivating": "stopped"}.get(service.get("ActiveState"), "unavailable")


def shortage_limit_active(db, now):
    """The same rule as resourceShortageLimit in render-admission.ts."""
    minutes = setting(db, "resource_shortage_limit_minutes",
                      int(os.environ.get("RESOURCE_SHORTAGE_LIMIT_MINUTES", "0")))
    measurement = setting(db, "worker_admission", None) or {}
    since = measurement.get("shortageSince")
    if not minutes > 0 or since is None or not 0 <= age_seconds(measurement["checkedAt"], now) <= 120:
        return False
    return age_seconds(since, datetime.datetime.fromisoformat(measurement["checkedAt"])) >= minutes * 60


def intake_component(db, api, now):
    if api not in ("running", "idle"):
        return {"state": "unknown" if api == "unknown" else "unavailable", "reasons": []}
    # The same instance-wide conditions as assertRenderAdmission. Limits for a
    # user or service account are not a state of the service.
    reasons = []
    if setting(db, "maintenance_mode", "normal") != "normal":
        reasons.append("maintenance")
    if shortage_limit_active(db, now):
        reasons.append("resource_shortage")
    active = db.execute("SELECT COUNT(*) FROM jobs WHERE status IN "
                        "('reserved','uploading','queued','validating','running')").fetchone()[0]
    if active >= setting(db, "max_queue_length", int(os.environ.get("MAX_QUEUE_LENGTH", "100"))):
        reasons.append("queue_full")
    storage = os.statvfs(os.environ.get("STORAGE_ROOT", "/var/lib/latex-renderer"))
    minimum = int(os.environ.get("MIN_FREE_STORAGE_BYTES", str(5 * 1024 ** 3)))
    if storage.f_bavail * storage.f_frsize < minimum:
        reasons.append("storage_low")
        if storage.f_blocks * storage.f_frsize < minimum:
            reasons.append("configuration")
    return {"state": "blocked" if reasons else "accepting", "reasons": reasons}


def start_component(db, now, worker, docker, output_failed):
    if worker == "unknown":
        return {"state": "unknown", "reasons": []}
    if worker in ("paused", "draining"):
        return {"state": "held", "reasons": [f"worker_{worker}"]}
    if worker not in ("running", "idle"):
        return {"state": "unavailable", "reasons": ["worker_unavailable"]}
    if docker == "failed":
        return {"state": "unavailable", "reasons": ["docker_unavailable"]}
    if output_failed:
        return {"state": "unavailable", "reasons": ["output_unavailable"]}
    counts = dict(db.execute("SELECT status,COUNT(*) FROM jobs WHERE status IN "
                             "('queued','validating','running') GROUP BY status"))
    # A stopped Worker measures again before it starts a Job.
    admission = current_admission(db, now) if worker == "running" else None
    if admission is not None and admission["reasons"]:
        reasons = [reason for reason in RESOURCE_REASONS if reason in admission["reasons"]]
        # Waiting does not help while the host is smaller than the requirement.
        impossible = any(finding.get("code") == "start_memory_exceeds_host"
                         for finding in admission.get("findings") or [])
        return {"state": "blocked" if impossible else "waiting",
                "reasons": reasons + (["configuration"] if impossible else []),
                "checkedAt": admission["checkedAt"]}
    if counts.get("validating") or counts.get("running"):
        return {"state": "busy", "reasons": []}
    if admission is not None:
        return {"state": "ready", "reasons": [], "checkedAt": admission["checkedAt"]}
    if counts.get("queued"):
        return {"state": "unknown", "reasons": ["measurement_outdated"]}
    return {"state": "idle", "reasons": []}


def components(database=DB, states=service_states, health=read_worker_health):
    """Separate states for administrators of this host. A normal idle stop, a
    fault and an unknown value stay different, and nothing is started."""
    now = datetime.datetime.now(datetime.timezone.utc)
    try:
        records = states("admin-api")
    except READ_ERRORS:
        records = None
    record = {}

    def current_health():
        record.update(health())
        return record

    base = snapshot(database, lambda: records or {}, current_health)
    reason = base.get("workerReason")
    output_failed = reason == "output_unavailable"
    unit = unit_state(records, "worker")
    worker = {"state": base["worker"]}
    if output_failed:
        # The process is alive; its render environment is not usable.
        worker["state"] = "running"
    elif base["worker"] == "unavailable":
        if reason == "activation_wait":
            worker["reason"] = reason
        elif unit in ("running", "idle"):
            worker["reason"] = "health_outdated" if unit == "running" else "status_unreadable"
        else:
            worker["state"] = unit
    docker = {"state": "unverified"}
    engine = record.get("engine")
    if (unit == "running" and worker["state"] in ("running", "paused", "draining") and
            isinstance(engine, dict) and engine.get("state") in ("ready", "failed")):
        docker = {"state": engine["state"], "checkedAt": engine.get("checkedAt")}
    api = unit_state(records, "api")
    value = {"checkedAt": base["checkedAt"], "api": {"state": api},
             "authentication": {"state": unit_state(records, "admin-api")}}
    if os.environ.get("DEPLOYMENT_MODE") == "standalone":
        gateway = unit_state(records, "standalone-gateway")
        value["gateway"] = {"state": gateway}
        if api in ("running", "idle"):
            api = gateway
    value.update(worker=worker, docker=docker)
    for name, inspect in (
            ("jobIntake", lambda db: intake_component(db, api, now)),
            ("renderStart", lambda db: start_component(
                db, now, worker["state"], docker["state"], output_failed))):
        try:
            db = open_database(database)
            try:
                value[name] = inspect(db)
            finally:
                db.close()
        except READ_ERRORS:
            value[name] = {"state": "unknown", "reasons": ["status_unreadable"]}
    value["metrics"] = {"enabled": metrics_enabled(), "access": "host-administrator"}
    return value


def metrics_enabled():
    return os.environ.get("RENDERER_METRICS_ENABLED") == "true"


def number(value):
    """A finite value that is not negative, or None. Unknown is never zero."""
    return value if type(value) in (int, float) and math.isfinite(value) and value >= 0 else None


def metrics(database=DB, counters=lambda: read_worker_health(WORKER_RUNTIME + "/metrics.json")):
    """Prometheus text from stored values. Nothing is measured here. A value
    that is missing, outdated or unsupported has no sample."""
    now = datetime.datetime.now(datetime.timezone.utc)
    lines = []

    def family(name, kind, text, samples):
        samples = [(suffix, labels, value) for suffix, labels, value in samples if number(value) is not None]
        if not samples:
            return
        lines.append(f"# HELP {name} {text}")
        lines.append(f"# TYPE {name} {kind}")
        for suffix, labels, value in samples:
            described = ",".join(f'{key}="{item}"' for key, item in labels)
            lines.append(f"{name}{suffix}{{{described}}} {value}" if described else f"{name}{suffix} {value}")

    counts = admission = worker = None
    try:
        db = open_database(database)
        try:
            counts = dict(db.execute("SELECT status,COUNT(*) FROM jobs WHERE status IN "
                                     "('queued','validating','running') GROUP BY status"))
            try:
                admission = current_admission(db, now)
            except READ_ERRORS:
                pass
        finally:
            db.close()
    except READ_ERRORS:
        pass
    try:
        value = counters()
        if value["stopping"] is False and -1 <= age_seconds(value["at"], now) <= 30:
            worker = value
    except READ_ERRORS:
        pass

    family("renderer_metrics_source_current", "gauge",
           "Whether a source has current values. The metrics of a source with 0 are absent.",
           [("", (("source", name),), int(source is not None)) for name, source in
            (("database", counts), ("resources", admission), ("worker", worker))])
    if counts is not None:
        family("renderer_queued_jobs", "gauge", "Render Jobs waiting in the queue of this installation.",
               [("", (), counts.get("queued", 0))])
        family("renderer_running_jobs", "gauge", "Render Jobs the Worker is processing, including validation.",
               [("", (), counts.get("validating", 0) + counts.get("running", 0))])
    if admission is not None:
        def part(name):
            item = admission.get(name)
            return item if isinstance(item, dict) else {}

        for name, key, text in (("renderer_memory_psi_ratio", "memoryPsi", "memory"),
                                ("renderer_io_psi_ratio", "ioPsi", "I/O")):
            pressure = part(key)
            percent = number(pressure.get("percent")) if pressure.get("status") == "ok" else None
            family(name, "gauge", f"Host {text} pressure, PSI full avg10, from 0 to 1.",
                   [("", (), None if percent is None else round(percent / 100, 6))])
        family("renderer_available_memory_bytes", "gauge", "Available host memory (MemAvailable).",
               [("", (), part("memory").get("availableBytes"))])
        storage = admission.get("storage")
        volumes = {}
        for entry in storage if isinstance(storage, list) else []:
            if isinstance(entry, dict) and entry.get("status") == "ok" and isinstance(entry.get("roles"), list):
                # Data and Docker on one file system are one value.
                role = next((role for role in ("data", "docker") if role in entry["roles"]), None)
                if role is not None:
                    volumes[role] = entry.get("availableBytes")
        family("renderer_available_storage_bytes", "gauge",
               "Free space for the services. The docker volume is present only on a separate file system.",
               [("", (("volume", role),), value) for role, value in volumes.items()])
        family("renderer_admission_blocked", "gauge",
               "Whether a host resource condition currently holds back new renders.",
               [("", (("reason", reason),), int(reason in admission["reasons"])) for reason in RESOURCE_REASONS])
        family("renderer_resource_measured_timestamp_seconds", "gauge",
               "Time of the resource measurement behind these values.",
               [("", (), round(datetime.datetime.fromisoformat(admission["checkedAt"]).timestamp(), 3))])
    if worker is not None:
        family("renderer_worker_start_time_seconds", "gauge",
               "Start of the Worker process. Its counters restart at zero then.",
               [("", (), worker.get("startTimeSeconds"))])
        family("renderer_resource_wait_seconds_total", "counter",
               "Time in which render Jobs were queued and none could start because of host resources.",
               [("", (), worker.get("resourceWaitSeconds"))])
        family("renderer_oom_total", "counter",
               "Render containers in which the kernel reported at least one OOM kill.",
               [("", (), worker.get("oomContainers"))])
        durations = []
        bounds, results = worker.get("jobDurationBounds"), worker.get("jobDurations")
        if isinstance(bounds, list) and len(bounds) <= 16 and isinstance(results, dict):
            for result in JOB_RESULTS:
                item = results.get(result)
                if not isinstance(item, dict) or not isinstance(item.get("buckets"), list) or \
                        len(item["buckets"]) != len(bounds) or \
                        any(number(entry) is None for entry in (*bounds, *item["buckets"], item.get("sum"), item.get("count"))):
                    continue
                label = ("result", result)
                durations += [("_bucket", (label, ("le", str(bound))), count)
                              for bound, count in zip(bounds, item["buckets"])]
                durations += [("_bucket", (label, ("le", "+Inf")), item["count"]),
                              ("_sum", (label,), item["sum"]), ("_count", (label,), item["count"])]
        family("renderer_job_duration_seconds", "histogram",
               "Processing time of finished render Jobs in the Worker, without the time in the queue.", durations)
    return "\n".join(lines) + "\n"


# A request that passed through a proxy carries at least one of these.
PROXY_HEADERS = (b"forwarded", b"via", b"x-real-ip", b"x-latex-renderer-client-ip")


def host_administrator(connection):
    """Root, or the account that already owns the application's data."""
    try:
        credentials = connection.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize("iII"))
        return struct.unpack("iII", credentials)[1] in (0, os.geteuid())
    except OSError:
        return False


def respond(connection, inspect=snapshot, *, inspect_components=components, read_metrics=metrics,
            authorized=host_administrator):
    connection.settimeout(3)
    stream = connection.makefile("rb")
    line = b""
    try:
        line = stream.readline(4097)
        if len(line) > 4096:
            raise ValueError("Request line too long")
        method, target, protocol = line.decode("ascii").strip().split(" ")
        if protocol not in ("HTTP/1.0", "HTTP/1.1"):
            raise ValueError("Invalid HTTP version")
        total = len(line)
        proxied = False
        for _ in range(64):
            header = stream.readline(4097)
            total += len(header)
            if total > 8192 or not header:
                raise ValueError("Invalid HTTP headers")
            if header == b"\r\n":
                break
            name = header.split(b":", 1)[0].strip().lower()
            proxied = proxied or name in PROXY_HEADERS or name.startswith((b"x-forwarded-", b"cf-"))
        else:
            raise ValueError("Too many HTTP headers")
        path = target.split("?", 1)[0]
        if method not in ("GET", "HEAD"):
            code, body = 405, {"error": "METHOD_NOT_ALLOWED"}
        elif path in ("/health", "/api/v1/health"):
            code, body = 200, {"status": "ok"}
        elif path in ("/health/rendering", "/health/status"):
            body = inspect()
            code = 200 if path == "/health/status" or body["rendering"] else 503
        elif path == "/health/components" and not proxied and authorized(connection):
            code, body = 200, inspect_components()
        elif path == "/metrics" and metrics_enabled() and not proxied and authorized(connection):
            code, body = 200, read_metrics()
        else:
            code, body = 404, {"error": "NOT_FOUND"}
    except (ValueError, UnicodeError, TimeoutError):
        code, body = 400, {"error": "BAD_REQUEST"}
    finally:
        stream.close()
    content_type = "application/json; charset=utf-8"
    if isinstance(body, str):
        content_type = "text/plain; version=0.0.4; charset=utf-8"
        data = body.encode()
    else:
        data = json.dumps(body, separators=(",", ":")).encode()
    reason = {200: "OK", 400: "Bad Request", 404: "Not Found", 405: "Method Not Allowed", 503: "Service Unavailable"}[code]
    headers = (f"HTTP/1.1 {code} {reason}\r\nContent-Type: {content_type}\r\n"
               f"Content-Length: {len(data)}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n").encode()
    connection.sendall(headers + (b"" if line.startswith(b"HEAD ") else data))


if __name__ == "__main__":
    with socket.socket(fileno=os.dup(0)) as connection:
        try:
            respond(connection)
        except OSError:
            pass  # A disconnected health client is not a service failure.
