"""No daemon, process or host timer is used."""
from contextlib import redirect_stdout
import io
from pathlib import Path
import runpy
import unittest
from unittest.mock import patch


class RecoveryWatchTest(unittest.TestCase):
    def setUp(self):
        watch = runpy.run_path(str(Path(__file__).with_name("https-recovery-watch.py")))["watch"]
        self.watch = watch
        module = watch.__globals__
        self.enterContext(patch.object(module["time"], "monotonic", return_value=100))
        self.enterContext(patch.object(module["time"], "sleep"))
        self.enterContext(patch.dict(module, {"query": self.query_value}))
        self.select = self.enterContext(patch.object(module["select"], "select", return_value=([1], [], [])))
        self.read = self.enterContext(patch.object(module["os"], "read", return_value=b"S"))
        self.launch = self.enterContext(patch.object(module["subprocess"], "Popen"))
        self.child = self.launch.return_value.__enter__.return_value
        self.child.stdout.read.return_value = b'{"scheduled":true}\n'
        self.child.wait.return_value = 0
        self.child.poll.return_value = None
        self.triggers = iter(["0", "0"])
        self.started = "0"
        self.due = 109000000
        self.jobs = ""
        self.output = self.enterContext(redirect_stdout(io.StringIO()))

    def query_value(self, command, *args):
        if command == "/usr/bin/busctl":
            self.assertEqual(args[:4], ("--system", "--json=short", "get-property", "org.freedesktop.systemd1"))
            path = "/org/freedesktop/systemd1/unit/latex_2drenderer_2dingress_2dcompletion_2e"
            if args[-1] == "ExecMainStartTimestampMonotonic":
                self.assertEqual(args[4:6], (path + "service", "org.freedesktop.systemd1.Service"))
                return '{"type":"t","data":%s}' % self.started
            self.assertEqual(args[4:6], (path + "timer", "org.freedesktop.systemd1.Timer"))
            if args[-1] == "LastTriggerUSecMonotonic":
                return '{"type":"t","data":%s}' % next(self.triggers)
            self.assertEqual(args[-1], "NextElapseUSecMonotonic")
            return '{"type":"t","data":%d}' % self.due
        if args[0] == "list-jobs":
            return self.jobs
        self.assertEqual((command, args[0]), ("/usr/bin/systemctl", "show"))
        self.assertFalse(args[2].endswith("Monotonic"))
        if args[1] == "stage0-record.service":
            return "active"
        return "waiting" if args[1].endswith(".timer") else "running"

    def test_releases_before_timer_and_waits_for_completion(self):
        self.child.poll.return_value = 0
        self.watch()
        self.assertEqual(self.select.call_args.args[-1], 8)
        self.assertEqual(self.output.getvalue(), '{"scheduled":true,"beforeTimer":true}\n')
        self.child.kill.assert_not_called()

    def test_never_starts_after_trigger_or_without_an_early_window(self):
        self.triggers = iter(["1", "0", "0"])
        with self.assertRaises(ValueError):
            self.watch()
        for self.due in (100500000, 120000000):
            with self.assertRaises(ValueError):
                self.watch()
        self.launch.assert_not_called()

    def test_queued_completion_is_already_too_late(self):
        self.jobs = "13 latex-renderer-ingress-completion.service start waiting"
        with self.assertRaises(ValueError):
            self.watch()
        self.launch.assert_not_called()

    def test_both_untriggered_properties_require_integer_zero(self):
        for self.started in ("1", "false", "0.0", '"0"'):
            with self.assertRaises(ValueError):
                self.watch()
        self.started = "0"
        self.triggers = iter(["false", "0.0", '"0"'])
        for _ in range(3):
            with self.assertRaises(ValueError):
                self.watch()
        self.launch.assert_not_called()

    def test_interrupted_or_late_sample_never_retries(self):
        self.select.return_value = ([], [], [])
        with self.assertRaises(ValueError):
            self.watch()
        self.child.kill.assert_called_once()
        self.launch.assert_called_once()
        self.read.assert_not_called()
        self.assertEqual(self.output.getvalue(), "")

    def test_rechecks_timer_after_release(self):
        self.triggers = iter(["0", "1"])
        with self.assertRaises(ValueError):
            self.watch()
        self.child.stdout.read.assert_not_called()
        self.child.kill.assert_called_once()

    def test_missing_marker_or_failed_final_proof(self):
        self.triggers = iter(["0"] * 4)
        self.read.return_value = b""
        with self.assertRaises(ValueError):
            self.watch()
        self.read.return_value = b"S"
        self.child.wait.return_value = 1
        with self.assertRaises(ValueError):
            self.watch()
        self.assertEqual(self.output.getvalue(), "")
