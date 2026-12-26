import datetime
import importlib.util
import json
import os
from pathlib import Path
import socket
import sqlite3
import tempfile
import threading
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("passive_health", Path(__file__).resolve().parents[1] / "deploy/scripts/passive-health.py")
health = importlib.util.module_from_spec(spec)
spec.loader.exec_module(health)


class FixtureCase(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="passive-health-")
        self.addCleanup(self.temporary.cleanup)
        self.path = str(Path(self.temporary.name) / "state.sqlite3")
        self.db = sqlite3.connect(self.path)
        self.addCleanup(self.db.close)
        self.db.executescript("""CREATE TABLE jobs(status TEXT,lease_owner TEXT);
          CREATE TABLE job_preview_requests(status TEXT,lease_owner TEXT);
          CREATE TABLE source_tree_readers(id TEXT); CREATE TABLE source_trees(status TEXT);
          CREATE TABLE system_settings(key TEXT,value_json TEXT);""")
        self.states = {}
        for name in ("api", "worker"):
            self.states[f"latex-renderer-{name}.service"] = {"LoadState": "loaded", "ActiveState": "inactive", "Result": "success", "MainPID": "1234"}
            self.states[f"latex-renderer-{name}.socket"] = {"ActiveState": "active", "SubState": "listening"}

    def response(self, request, **options):
        client, server = socket.socketpair()
        def serve():
            with server:
                health.respond(server, lambda: {"rendering": False, "worker": "unavailable"}, **options)
        thread = threading.Thread(target=serve)
        thread.start()
        try:
            client.settimeout(5)
            client.sendall(request)
            data = bytearray()
            while chunk := client.recv(4096):
                data.extend(chunk)
            return bytes(data)
        finally:
            client.close()
            thread.join(timeout=5)
            self.assertFalse(thread.is_alive())


class PassiveHealthTests(FixtureCase):
    def snapshot(self):
        return health.snapshot(self.path, lambda: self.states)

    def test_idle_is_healthy_without_starting_node_or_engine(self):
        state = self.snapshot()
        self.assertTrue(state["api"])
        self.assertTrue(state["rendering"])
        self.assertEqual(state["worker"], "idle")

    def test_pending_user_work_is_not_healthy_idle(self):
        for status, owner in (("queued", None), ("running", "owner")):
            with self.subTest(status=status):
                self.db.execute("INSERT INTO jobs VALUES (?,?)", (status, owner))
                self.db.commit()
                self.assertFalse(self.snapshot()["rendering"])
                self.db.execute("DELETE FROM jobs")
                self.db.commit()

    def test_standalone_health_requires_gateway_listener_or_process(self):
        with patch.dict("os.environ", {"DEPLOYMENT_MODE": "standalone"}):
            self.assertFalse(self.snapshot()["api"])
            self.states["latex-renderer-standalone-gateway.service"] = {"LoadState": "loaded", "ActiveState": "inactive", "Result": "success"}
            self.states["latex-renderer-standalone-gateway.socket"] = {"ActiveState": "active", "SubState": "listening"}
            self.assertTrue(self.snapshot()["api"])
            self.states["latex-renderer-standalone-gateway.socket"]["ActiveState"] = "failed"
            self.assertFalse(self.snapshot()["api"])

    def test_pdf_inspection_and_document_probe_use_the_same_demand_queries(self):
        now = "2026-11-27T00:00:00.000Z"
        self.db.executescript("""CREATE TABLE pdf_inspections(status TEXT,expires_at TEXT);
          CREATE TABLE document_probes(status TEXT,expires_at TEXT);
          CREATE TABLE pdf_inspection_uploads(expires_at TEXT);
          INSERT INTO pdf_inspections VALUES('queued','2026-11-26T23:59:00.000Z');
          INSERT INTO document_probes VALUES('queued','2026-11-26T23:59:00.000Z');
          INSERT INTO pdf_inspection_uploads VALUES('2026-11-26T23:59:00.000Z');""")
        self.assertTrue(health.worker_has_demand(self.db, now))
        self.assertFalse(health.worker_has_demand(self.db, now, include_maintenance=False))
        for table in ("pdf_inspections", "document_probes"):
            self.db.execute(f"UPDATE {table} SET status='running'")
            self.assertTrue(health.worker_has_demand(self.db, now, include_maintenance=False))
            self.db.execute(f"UPDATE {table} SET status='queued'")
        self.db.execute("UPDATE document_probes SET expires_at='2026-11-27T00:01:00.000Z'")
        self.assertTrue(health.worker_has_demand(self.db, now, include_maintenance=False))
    def test_cleanup_does_not_count_as_user_facing_downtime(self):
        self.db.execute("INSERT INTO source_trees VALUES ('deleting')")
        self.db.execute("INSERT INTO system_settings VALUES ('maintenance_mode','\"reject-new-jobs\"')")
        self.db.commit()
        self.assertTrue(self.snapshot()["rendering"])
        self.assertEqual(self.snapshot()["worker"], "idle")
        self.db.execute("INSERT INTO jobs VALUES ('queued',NULL)")
        self.db.commit()
        self.assertFalse(self.snapshot()["rendering"])

    def test_failed_missing_and_stopped_listener_are_unavailable(self):
        for state in ("failed", "inactive"):
            self.states["latex-renderer-worker.socket"]["ActiveState"] = state
            self.assertFalse(self.snapshot()["rendering"])
        self.states["latex-renderer-worker.socket"]["ActiveState"] = "active"
        self.states["latex-renderer-worker.service"]["Result"] = "exit-code"
        self.assertFalse(self.snapshot()["rendering"])

    def test_maintenance_mode_and_corrupt_state_fail_closed(self):
        self.db.execute("INSERT INTO system_settings VALUES ('worker_mode','\"paused\"')")
        self.db.commit()
        self.assertFalse(self.snapshot()["rendering"])
        self.db.execute("UPDATE system_settings SET value_json='broken'")
        self.db.commit()
        self.assertEqual(self.snapshot()["worker"], "unavailable")
        missing = str(Path(self.temporary.name) / "missing.sqlite3")
        self.assertFalse(health.snapshot(missing, lambda: self.states)["rendering"])
        self.assertFalse(Path(missing).exists())

    def test_running_requires_fresh_matching_process_health(self):
        self.states["latex-renderer-worker.service"]["ActiveState"] = "active"
        record = {"pid": 1234, "at": datetime.datetime.now(datetime.timezone.utc).isoformat(), "stopping": False}
        inspect = lambda: health.snapshot(self.path, lambda: self.states, lambda: record)
        self.assertTrue(inspect()["rendering"])
        record["pid"] = 1235
        self.assertFalse(inspect()["rendering"])
        record["pid"] = 1234
        record["stopping"] = True
        self.assertFalse(inspect()["rendering"])

    def test_http_surface_is_bounded_and_has_no_mutation_or_file_route(self):
        self.assertIn(b"200 OK", self.response(b"GET /health HTTP/1.1\r\nHost: fixture\r\n\r\n"))
        self.assertIn(b"503 Service Unavailable", self.response(b"GET /health/rendering HTTP/1.1\r\n\r\n"))
        self.assertIn(b"405 Method Not Allowed", self.response(b"POST /health HTTP/1.1\r\n\r\n"))
        self.assertIn(b"404 Not Found", self.response(b"GET /../../etc/passwd HTTP/1.1\r\n\r\n"))
        response = self.response(b"HEAD /health HTTP/1.1\r\n\r\n")
        self.assertTrue(response.endswith(b"\r\n\r\n"))
        self.assertIn(b"Cache-Control: no-store", response)
        self.assertIn(b"400 Bad Request", self.response(b"GET /" + b"x" * 4200 + b" HTTP/1.1\r\n\r\n"))


class ComponentTests(FixtureCase):
    """Separate states and metrics. Every value comes from a fixture."""

    def setUp(self):
        super().setUp()
        for name in ("admin-api", "standalone-gateway"):
            self.states[f"latex-renderer-{name}.service"] = {"LoadState": "loaded", "ActiveState": "inactive", "Result": "success"}
            self.states[f"latex-renderer-{name}.socket"] = {"ActiveState": "active", "SubState": "listening"}
        environment = patch.dict("os.environ", {
            "STORAGE_ROOT": self.temporary.name, "MIN_FREE_STORAGE_BYTES": "1", "MAX_QUEUE_LENGTH": "3"})
        environment.start()
        self.addCleanup(environment.stop)
        for name in ("RENDERER_METRICS_ENABLED", "DEPLOYMENT_MODE"):
            os.environ.pop(name, None)
        self.record = {"pid": 1234, "at": self.at(), "stopping": False,
                       "engine": {"state": "ready", "checkedAt": self.at(-60)}}

    @staticmethod
    def at(offset=0):
        moment = datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(seconds=offset)
        return moment.isoformat(timespec="milliseconds").replace("+00:00", "Z")

    def store(self, key, value):
        self.db.execute("DELETE FROM system_settings WHERE key=?", (key,))
        self.db.execute("INSERT INTO system_settings VALUES (?,?)", (key, json.dumps(value)))
        self.db.commit()

    def jobs(self, *statuses):
        self.db.execute("DELETE FROM jobs")
        self.db.executemany("INSERT INTO jobs VALUES (?,NULL)", [(status,) for status in statuses])
        self.db.commit()

    def admission(self, *reasons, age=1, **extra):
        self.store("worker_admission", {
            "state": reasons[0] if reasons else "ready", "reasons": list(reasons), "checkedAt": self.at(-age),
            "memory": {"availableBytes": 2_000_000_000},
            "memoryPsi": {"status": "ok", "percent": 12.5}, "ioPsi": {"status": "ok", "percent": 0},
            "storage": [{"roles": ["data", "docker"], "status": "ok", "availableBytes": 7_000_000_000}],
            "findings": [], **extra})

    def run_worker(self):
        self.states["latex-renderer-worker.service"]["ActiveState"] = "active"

    def components(self):
        return health.components(self.path, lambda *_: self.states, lambda: self.record)

    def start(self):
        value = self.components()["renderStart"]
        return value["state"], value["reasons"]

    def test_idle_services_are_not_a_fault_and_not_a_verified_start(self):
        value = self.components()
        for name in ("api", "authentication", "worker"):
            self.assertEqual(value[name], {"state": "idle"})
        self.assertEqual(value["docker"], {"state": "unverified"})
        self.assertEqual(value["jobIntake"], {"state": "accepting", "reasons": []})
        self.assertEqual(value["renderStart"], {"state": "idle", "reasons": []})
        self.assertNotIn("gateway", value)
        self.assertEqual(value["metrics"], {"enabled": False, "access": "host-administrator"})

    def test_resource_shortage_only_holds_the_start(self):
        self.run_worker()
        self.jobs("queued")
        self.admission("memory_low", "io_pressure")
        value = self.components()
        self.assertEqual(value["worker"], {"state": "running"})
        self.assertEqual(value["docker"]["state"], "ready")
        self.assertEqual(value["jobIntake"]["state"], "accepting")
        self.assertEqual(self.start(), ("waiting", ["memory_low", "io_pressure"]))
        # The existing liveness contract does not change either.
        base = health.snapshot(self.path, lambda: self.states, lambda: self.record)
        self.assertEqual((base["api"], base["rendering"], base["worker"]), (True, True, "running"))
        self.assertEqual(set(base), {"api", "rendering", "worker", "checkedAt"})
        self.admission()
        self.assertEqual(self.start(), ("ready", []))

    def test_configuration_unmeasured_busy_and_outdated_starts_differ(self):
        self.run_worker()
        self.jobs("queued")
        self.admission("memory_low", findings=[{"code": "start_memory_exceeds_host", "severity": "blocking"}])
        self.assertEqual(self.start(), ("blocked", ["memory_low", "configuration"]))
        self.admission("metrics_unavailable", "unexpected value")
        self.assertEqual(self.start(), ("waiting", ["metrics_unavailable"]))
        self.admission(age=91)
        self.assertEqual(self.start(), ("unknown", ["measurement_outdated"]))
        self.jobs("queued", "running")
        self.assertEqual(self.start(), ("busy", []))
        self.jobs()
        self.assertEqual(self.start(), ("idle", []))

    def test_modes_docker_failure_and_outdated_health_are_separate(self):
        self.run_worker()
        self.admission()
        for mode in ("paused", "draining"):
            self.store("worker_mode", mode)
            self.assertEqual(self.components()["worker"], {"state": mode})
            self.assertEqual(self.start(), ("held", [f"worker_{mode}"]))
        self.store("worker_mode", "running")
        self.record["output"] = {"lastVerification": {"result": "failed"}}
        self.assertEqual(self.components()["worker"], {"state": "running"})
        self.assertEqual(self.start(), ("unavailable", ["output_unavailable"]))
        self.record["engine"]["state"] = "failed"
        self.assertEqual(self.components()["docker"]["state"], "failed")
        self.assertEqual(self.start(), ("unavailable", ["docker_unavailable"]))
        self.record["at"] = self.at(-31)
        value = self.components()
        self.assertEqual(value["worker"], {"state": "unavailable", "reason": "health_outdated"})
        self.assertEqual(value["docker"], {"state": "unverified"})
        self.assertEqual(value["renderStart"], {"state": "unavailable", "reasons": ["worker_unavailable"]})

    def test_failed_starting_stopped_and_unreadable_units_differ(self):
        service = self.states["latex-renderer-worker.service"]
        listener = self.states["latex-renderer-worker.socket"]
        service["ActiveState"] = "activating"
        self.assertEqual(self.components()["worker"], {"state": "starting"})
        service["ActiveState"], listener["ActiveState"] = "inactive", "inactive"
        self.assertEqual(self.components()["worker"], {"state": "stopped"})
        listener["ActiveState"] = "failed"
        self.assertEqual(self.components()["worker"], {"state": "failed"})
        listener["ActiveState"], service["Result"] = "active", "exit-code"
        self.assertEqual(self.components()["worker"], {"state": "failed"})
        service["Result"] = "success"
        self.jobs("queued")
        self.assertEqual(self.components()["worker"], {"state": "unavailable", "reason": "activation_wait"})

        def unreadable(*_):
            raise OSError("fixture")
        value = health.components(self.path, unreadable, lambda: self.record)
        for name in ("api", "authentication", "worker", "jobIntake", "renderStart"):
            self.assertEqual(value[name]["state"], "unknown", name)
        missing = health.components(str(Path(self.temporary.name) / "missing.sqlite3"), lambda *_: self.states, lambda: self.record)
        self.assertEqual(missing["jobIntake"], {"state": "unknown", "reasons": ["status_unreadable"]})
        self.assertEqual(missing["worker"], {"state": "unavailable", "reason": "status_unreadable"})

    def test_job_intake_names_each_instance_wide_reason(self):
        self.store("maintenance_mode", "read-only")
        self.jobs("queued", "running", "reserved", "succeeded")
        self.assertEqual(self.components()["jobIntake"], {"state": "blocked", "reasons": ["maintenance", "queue_full"]})
        self.store("max_queue_length", 4)
        self.store("maintenance_mode", "normal")
        self.assertEqual(self.components()["jobIntake"]["state"], "accepting")
        with patch.dict("os.environ", {"MIN_FREE_STORAGE_BYTES": str(2 ** 62)}):
            self.assertEqual(self.components()["jobIntake"]["reasons"], ["storage_low", "configuration"])
        with patch.dict("os.environ", {"DEPLOYMENT_MODE": "standalone"}):
            self.states["latex-renderer-standalone-gateway.service"]["Result"] = "exit-code"
            value = self.components()
            self.assertEqual((value["gateway"]["state"], value["jobIntake"]["state"]), ("failed", "unavailable"))
        self.states["latex-renderer-api.service"]["ActiveState"] = "failed"
        self.assertEqual(self.components()["jobIntake"]["state"], "unavailable")

    def test_job_intake_follows_the_automatic_limit(self):
        def intake(age=0, minutes=30):
            self.admission("memory_low", age=age, shortageSince=self.at(-age - minutes * 60))
            return self.components()["jobIntake"]
        accepting = {"state": "accepting", "reasons": []}
        self.assertEqual(intake(), accepting)
        self.store("resource_shortage_limit_minutes", 30)
        blocked = {"state": "blocked", "reasons": ["resource_shortage"]}
        self.assertEqual(intake(), blocked)
        self.assertEqual(intake(age=110), blocked)
        self.assertEqual(intake(age=125), accepting)
        self.assertEqual(intake(minutes=29), accepting)
        self.admission()
        self.assertEqual(self.components()["jobIntake"], accepting)
        self.store("resource_shortage_limit_minutes", 0)
        with patch.dict("os.environ", {"RESOURCE_SHORTAGE_LIMIT_MINUTES": "30"}):
            self.assertEqual(intake(), accepting)

    def counters(self, **extra):
        return {"at": self.at(), "stopping": False, "startTimeSeconds": 1000.5, "resourceWaitSeconds": 12.5,
                "jobDurationBounds": [5, 60],
                "jobDurations": {"succeeded": {"buckets": [1, 3], "sum": 90.25, "count": 4},
                                 'x"} injected': {"buckets": [1, 1], "sum": 1, "count": 1}}, **extra}

    def metrics(self, **extra):
        text = health.metrics(self.path, lambda: self.counters(**extra))
        self.assertTrue(text.endswith("\n"))
        samples = {}
        for line in text.splitlines():
            if not line.startswith("#"):
                name, value = line.rsplit(" ", 1)
                self.assertNotIn(name, samples)
                self.assertRegex(name, r'^renderer_[a-z_]+(\{[a-z]+="[A-Za-z0-9_.+]+"(,[a-z]+="[A-Za-z0-9_.+]+")*\})?$')
                samples[name] = float(value)
        return text, samples

    def test_metrics_have_units_and_bounded_labels(self):
        self.jobs("queued", "queued", "validating", "running", "succeeded")
        self.admission("memory_low")
        text, samples = self.metrics(oomContainers=2)
        self.assertEqual(samples["renderer_memory_psi_ratio"], 0.125)
        self.assertEqual(samples["renderer_io_psi_ratio"], 0)
        self.assertEqual(samples["renderer_available_memory_bytes"], 2_000_000_000)
        self.assertEqual(samples['renderer_available_storage_bytes{volume="data"}'], 7_000_000_000)
        self.assertNotIn('renderer_available_storage_bytes{volume="docker"}', samples)
        self.assertEqual((samples["renderer_queued_jobs"], samples["renderer_running_jobs"]), (2, 2))
        blocked = {name: value for name, value in samples.items() if name.startswith("renderer_admission_blocked")}
        self.assertEqual(len(blocked), 6)
        self.assertEqual([name for name, value in blocked.items() if value], ['renderer_admission_blocked{reason="memory_low"}'])
        self.assertEqual(samples["renderer_resource_wait_seconds_total"], 12.5)
        self.assertEqual(samples["renderer_worker_start_time_seconds"], 1000.5)
        self.assertEqual(samples["renderer_oom_total"], 2)
        self.assertEqual(samples['renderer_job_duration_seconds_bucket{result="succeeded",le="60"}'], 3)
        self.assertEqual(samples['renderer_job_duration_seconds_bucket{result="succeeded",le="+Inf"}'], 4)
        self.assertEqual(samples['renderer_job_duration_seconds_count{result="succeeded"}'], 4)
        self.assertNotIn("injected", text)
        for name in {name.split("{")[0] for name in samples}:
            base = name.removesuffix("_bucket").removesuffix("_sum").removesuffix("_count")
            self.assertEqual(text.count(f"# TYPE {base} "), 1)

    def test_metrics_omit_values_that_are_not_current(self):
        self.admission("memory_low", age=91)
        _, samples = self.metrics(at=self.at(-31))
        self.assertEqual(samples, {
            'renderer_metrics_source_current{source="database"}': 1,
            'renderer_metrics_source_current{source="resources"}': 0,
            'renderer_metrics_source_current{source="worker"}': 0,
            "renderer_queued_jobs": 0, "renderer_running_jobs": 0})
        self.admission(memoryPsi={"status": "unsupported", "percent": None}, ioPsi={"status": "failed", "percent": 3},
                       memory={"availableBytes": None}, storage=[{"roles": ["data"], "status": "failed", "availableBytes": None}])
        _, samples = self.metrics(resourceWaitSeconds="text", stopping=False)
        for name in ("renderer_memory_psi_ratio", "renderer_io_psi_ratio", "renderer_available_memory_bytes",
                     'renderer_available_storage_bytes{volume="data"}', "renderer_resource_wait_seconds_total",
                     "renderer_oom_total"):
            self.assertNotIn(name, samples)
        _, samples = self.metrics(stopping=True)
        self.assertEqual(samples['renderer_metrics_source_current{source="worker"}'], 0)

        def missing():
            raise FileNotFoundError
        text = health.metrics(str(Path(self.temporary.name) / "missing.sqlite3"), missing)
        self.assertNotIn("renderer_queued_jobs", text)
        self.assertEqual(text.count("\nrenderer_metrics_source_current"), 3)

    def test_a_scrape_does_not_query_services_or_write(self):
        self.jobs("queued")
        self.db.close()
        before = Path(self.path).read_bytes()
        with patch.object(health.subprocess, "run", side_effect=AssertionError("no command")):
            self.assertIn("renderer_queued_jobs 1", health.metrics(self.path, self.counters))
        self.assertEqual(Path(self.path).read_bytes(), before)

    def test_new_routes_are_only_for_the_host_administrator(self):
        options = {"inspect_components": lambda: {"api": {"state": "idle"}}, "read_metrics": lambda: "renderer_queued_jobs 0\n"}
        request = b"GET %s HTTP/1.1\r\n%s\r\n"
        with patch.dict("os.environ", {"RENDERER_METRICS_ENABLED": "true"}):
            response = self.response(request % (b"/metrics", b""), **options)
            self.assertIn(b"200 OK", response)
            self.assertIn(b"Content-Type: text/plain; version=0.0.4; charset=utf-8", response)
            self.assertTrue(response.endswith(b"\r\n\r\nrenderer_queued_jobs 0\n"))
            self.assertIn(b'{"api":{"state":"idle"}}', self.response(request % (b"/health/components", b""), **options))
            for path in (b"/metrics", b"/health/components"):
                self.assertIn(b"404 Not Found", self.response(request % (path, b""), authorized=lambda _: False, **options))
                for name in (b"X-Forwarded-For", b"x-real-ip", b"CF-Ray", b"Forwarded", b"Via"):
                    self.assertIn(b"404 Not Found", self.response(request % (path, name + b": 192.0.2.1\r\n"), **options))
        for value in ("false", "1", ""):
            with patch.dict("os.environ", {"RENDERER_METRICS_ENABLED": value}):
                self.assertIn(b"404 Not Found", self.response(request % (b"/metrics", b""), **options))

    def test_only_root_and_the_application_account_are_host_administrators(self):
        client, server = socket.socketpair()
        with client, server:
            self.assertTrue(health.host_administrator(server))
            with patch.object(health.os, "geteuid", return_value=os.getuid() + 1):
                self.assertEqual(health.host_administrator(server), os.getuid() == 0)


if __name__ == "__main__":
    unittest.main()
