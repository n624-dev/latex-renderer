import os
from pathlib import Path
import shutil
import tempfile
import unittest

import guest_state


class GuestStateTest(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory(dir=os.environ["TMPDIR"])
        self.addCleanup(work.cleanup)
        self.root = Path(work.name)

        self.pid_one = self.root / "proc/1/comm"
        self.pid_one.parent.mkdir(parents=True)
        self.pid_one.write_text("systemd\n", encoding="utf-8")
        self.boot_units()
        self.marker = guest_state.seed(self.root)

    def boot_units(self):
        guest_state.record_unit(self.root, "prepare")
        guest_state.record_unit(self.root, "record")

    def restart(self):
        shutil.rmtree(self.root / "run")
        self.boot_units()

    def test_checks_state_before_and_after_restart(self):
        guest_state.verify(self.root, self.marker, restarted=False)
        self.restart()
        guest_state.verify(self.root, self.marker, restarted=True)

    def test_requires_systemd_as_pid_one(self):
        self.pid_one.write_text("bash\n", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "systemd as PID 1"):
            guest_state.verify(self.root, self.marker, restarted=False)

    def test_requires_preparation_before_recording(self):
        shutil.rmtree(self.root / "run")
        with self.assertRaisesRegex(ValueError, "prepare unit must run before"):
            guest_state.record_unit(self.root, "record")

    def test_requires_both_units_in_order_on_each_boot(self):
        self.restart()
        journal = self.root / "var/lib/stage0-host/units"
        for second_boot in ("prepare\n", "record\nprepare\n", "prepare\nrecord\nrecord\n"):
            with self.subTest(second_boot=second_boot):
                journal.write_text("prepare\nrecord\n" + second_boot, encoding="utf-8")
                with self.assertRaisesRegex(ValueError, "once, in order"):
                    guest_state.verify(self.root, self.marker, restarted=True)

    def test_prepare_requires_clean_runtime_state_before_recording(self):
        runtime = self.root / "run/stage0-host"
        journal = self.root / "var/lib/stage0-host/units"
        for name in ("marker", "prepared"):
            with self.subTest(name=name):
                shutil.rmtree(runtime)
                runtime.mkdir()
                (runtime / name).touch()
                with self.assertRaisesRegex(ValueError, "clean state in /run"):
                    guest_state.record_unit(self.root, "prepare")
                self.assertEqual(journal.read_text(encoding="utf-8"), "prepare\nrecord\n")

    def test_requires_prepared_file_after_restart(self):
        self.restart()
        (self.root / "run/stage0-host/prepared").unlink()
        with self.assertRaisesRegex(ValueError, "prepared file in /run"):
            guest_state.verify(self.root, self.marker, restarted=True)

    def test_requires_a_clean_run_directory(self):
        self.restart()
        (self.root / "run/stage0-host/marker").write_text(self.marker, encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "survived in /run"):
            guest_state.verify(self.root, self.marker, restarted=True)

    def test_requires_persistence_in_each_directory(self):
        self.restart()
        for directory in ("opt", "etc", "var/lib"):
            with self.subTest(directory=directory):
                marker_file = self.root / directory / "stage0-host/marker"
                marker_file.write_text("changed", encoding="utf-8")
                with self.assertRaisesRegex(ValueError, f"Persistent data in /{directory}"):
                    guest_state.verify(self.root, self.marker, restarted=True)
                marker_file.write_text(self.marker, encoding="utf-8")
