"""Run the package guard against private files and real Linux flock descriptions."""
import fcntl
import os
from pathlib import Path
import runpy
import unittest
from unittest.mock import patch


fixtures = runpy.run_path(str(Path(__file__).with_name("privileged-runtime-fixtures.py")))
guard = fixtures["runtime"]
commands = (["updater-bootstrap", "upgrade", "1.8.0"], ["updater-bootstrap", "recover"],
            ["bootstrap-boot"], ["bootstrap-resume"])
entries = ("journal.json", "ingress-reload.json", "journal.json.server-setup-tmp",
           "ingress-reload.json.server-setup-tmp")


class BootstrapInterlock(fixtures["RuntimeFixture"]):
    def setUp(self):
        super().setUp()
        self.updater()
        self.mutation = Path(guard.MUTATION_PATH)
        self.helper = self.root / "update-staging/update-helper.lock"
        self.helper.unlink()
        self.settings = self.root / "settings"
        self.transaction = self.settings / "installation-transaction"
        self.intent = self.write("updater/host-policy-bootstrap.json", "keep intent", 0o600)
        retained = self.write("updater/bootstrap-recovery/privileged-runtime.py", "retained")
        self.addCleanup(os.chdir, os.getcwd())
        os.chdir(retained.parent)
        self.enterContext(patch.multiple(guard, BOOT_SETTINGS=str(self.settings), __file__=str(retained)))
        self.enterContext(patch.object(self.host, "geteuid", return_value=0))
        self.enterContext(patch.object(guard.time, "sleep", side_effect=AssertionError("recursive wait")))
        self.real_launch = guard.launch_updater
        self.launch = self.enterContext(patch.object(guard, "launch_updater"))

    def refused(self, args):
        with self.subTest(args=args), self.assertRaises((ValueError, OSError)):
            guard.main(args)
        self.launch.assert_not_called()
        self.assertFalse(self.helper.exists())
        self.assertEqual(self.intent.read_text(), "keep intent")
        self.assertEqual(Path(guard.__file__).read_text(), "retained")
        with self.mutation.open() as free:
            fcntl.flock(free, fcntl.LOCK_EX | fcntl.LOCK_NB)

    def test_under_lock_before_creating_helper_or_pins(self):
        self.transaction.mkdir(parents=True, mode=0o700)
        original = guard.boot_journals

        def inspect():
            with self.mutation.open() as other, self.assertRaises(BlockingIOError):
                fcntl.flock(other, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return original()

        with patch.object(guard, "boot_journals", side_effect=inspect), patch.object(guard, "GenerationPins") as pins:
            for name in entries:
                path = self.write(self.transaction / name, "opaque evidence", 0o600)
                before = path.stat()
                for command in commands:
                    self.refused(command)
                self.assertEqual(path.read_text(), "opaque evidence")
                self.assertEqual(path.stat().st_ctime_ns, before.st_ctime_ns)
                path.unlink()
            pins.assert_not_called()

    def test_uncertain_metadata_and_multiple_conflicts(self):
        self.settings.symlink_to("missing")
        self.refused(commands[0])
        self.settings.unlink()
        self.transaction.mkdir(parents=True, mode=0o755)
        self.refused(commands[1])
        self.transaction.chmod(0o700)
        self.host.owners[str(self.transaction)] = 1
        self.refused(commands[2])
        self.host.owners.clear()
        original = self.host.stat

        def unreadable(name, **options):
            if name == entries[-1]:
                raise PermissionError()
            return original(name, **options)

        with patch.object(self.host, "stat", side_effect=unreadable):
            self.refused(commands[3])
        for name in entries:
            (self.transaction / name).symlink_to("missing")
        for command in commands:
            self.refused(command)
        for name in entries:
            self.assertEqual(os.readlink(self.transaction / name), "missing")

    def test_directory_changed_during_inspection(self):
        self.transaction.mkdir(parents=True, mode=0o700)
        original = self.host.stat

        def replace(name, **options):
            if name == "ingress-reload.json":
                self.transaction.rename(self.settings / "old")
                self.transaction.mkdir(mode=0o700)
                self.write(self.transaction / entries[0], "new")
            return original(name, **options)

        with patch.object(self.host, "stat", side_effect=replace):
            self.refused(commands[1])
        self.assertEqual((self.transaction / entries[0]).read_text(), "new")

    def test_launch_rechecks_after_helper_admission(self):
        self.transaction.mkdir(parents=True, mode=0o700)
        with guard.ExitStack() as stack, guard.GenerationPins() as pins:
            pins.admission = guard.admission_locks(stack, commands[0])
            evidence = self.write(self.transaction / entries[0], "appeared")
            with self.assertRaisesRegex(ValueError, "setup or ingress"):
                self.real_launch(pins, "bootstrap", commands[0][1:])
            self.assertEqual(evidence.read_text(), "appeared")
            self.assertFalse(pins.locks)

    def test_gc_checks_before_helper_even_for_older_slots_but_allows_review(self):
        self.intent.unlink()
        self.transaction.mkdir(parents=True, mode=0o700)
        for name in entries:
            path = self.write(self.transaction / name, "opaque", 0o600)
            before = path.stat()
            with self.assertRaisesRegex(ValueError, "before collection"):
                guard.main(["recovery-point", "gc"])
            self.assertEqual(path.stat().st_ctime_ns, before.st_ctime_ns)
            self.assertFalse(self.helper.exists())
            self.launch.assert_not_called()
            path.unlink()
        self.transaction.chmod(0o755)
        with self.assertRaisesRegex(ValueError, "transaction directory"):
            guard.main(["recovery-point", "gc"])
        self.assertFalse(self.helper.exists())
        self.transaction.chmod(0o700)
        pending = self.write(self.transaction / entries[1], "pending", 0o600)
        for args in (["status"], ["acknowledge", "rp-1234567890123-abcdefabcdef"]):
            guard.main(["recovery-point", *args])
            self.assertEqual(self.launch.call_args.args[1:], ("points", args))
        self.assertEqual(pending.read_text(), "pending")
        pending.unlink()
        guard.main(["recovery-point", "gc"])
        self.assertEqual(self.launch.call_args.args[1:], ("points", ["gc"]))

    def test_clear_missing_and_private_empty_store_keep_both_locks(self):
        def launch(pins, action, arguments):
            self.assertEqual(action, "bootstrap")
            self.assertEqual(len(pins.admission), 2)
            for path, fd in zip((self.mutation, self.helper), pins.admission):
                self.assertTrue(os.path.samestat(path.stat(), os.fstat(fd)))
                with path.open() as other, self.assertRaises(BlockingIOError):
                    fcntl.flock(other, fcntl.LOCK_EX | fcntl.LOCK_NB)

        self.launch.side_effect = launch
        for directory in (None, self.settings, self.transaction):
            if directory:
                directory.mkdir(mode=0o700)
            for command in commands:
                guard.main(command)
        self.assertEqual(self.launch.call_count, len(commands) * 3)

    def test_clean_startup_does_not_wait_for_mutation_owner(self):
        self.intent.unlink()
        self.write(self.transaction / entries[0], "pending")
        with self.mutation.open() as held, patch.object(guard, "boot_journals") as journals:
            fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)
            guard.main(["bootstrap-boot"])
            self.launch.assert_not_called()
            for command in ("updater-recover", "updater-controller", "updater-prepare"):
                guard.main([command])
                self.assertEqual(self.launch.call_args.args[0].admission, ())
            journals.assert_not_called()
            with self.assertRaises(guard.GenerationBusy):
                guard.main(commands[0])
        self.assertFalse(self.helper.exists())

    def test_pending_slot_and_installed_driver_cannot_replace_tools(self):
        self.intent.unlink()
        self.transaction.mkdir(parents=True, mode=0o700)
        evidence = self.write(self.transaction / entries[-1], "keep")
        with patch.object(guard, "updater_state", return_value={"pending": {"from": "old"}}), \
                patch.object(guard, "deployment_tools") as tools:
            for command in (["updater-recover"], ["updater-helper"],
                            ["deployment-driver", "install-host", str(self.root / "releases/old")]):
                with self.assertRaisesRegex(ValueError, "setup or ingress"):
                    guard.main(command)
            tools.assert_not_called()
        self.launch.assert_not_called()
        self.assertEqual(evidence.read_text(), "keep")
        self.assertFalse(self.helper.exists())

    def test_application_helper_refuses_before_lock_maintenance_then_retries(self):
        self.intent.unlink()
        self.transaction.mkdir(parents=True, mode=0o700)
        original = guard.boot_journals

        def inspect():
            with self.mutation.open() as other, self.assertRaises(BlockingIOError):
                fcntl.flock(other, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return original()

        with patch.object(guard, "boot_journals", side_effect=inspect), \
                patch.object(guard, "GenerationPins") as pins:
            for name in entries:
                evidence = self.write(self.transaction / name, "opaque", 0o600)
                before = evidence.stat()
                with self.subTest(name=name), self.assertRaises(SystemExit) as refusal:
                    guard.cli(["updater-helper"])
                self.assertEqual(refusal.exception.code, os.EX_TEMPFAIL)
                self.assertFalse(self.helper.exists())
                self.assertEqual(evidence.stat().st_ctime_ns, before.st_ctime_ns)
                self.assertEqual(evidence.read_text(), "opaque")
                evidence.unlink()
            self.write(self.helper, mode=0o640)
            before = self.helper.stat()
            self.transaction.chmod(0o750)
            with self.assertRaises(guard.GenerationBusy):
                guard.main(["updater-helper"])
            self.assertEqual(self.helper.stat().st_ctime_ns, before.st_ctime_ns)
            self.assertEqual(self.helper.stat().st_mode, before.st_mode)
            pins.assert_not_called()
        self.launch.assert_not_called()
        self.transaction.chmod(0o700)
        guard.main(["updater-helper"])
        self.assertEqual(len(self.launch.call_args.args[0].admission), 2)
        self.assertEqual(self.helper.stat().st_mode & 0o777, 0o600)

    def test_driver_refuses_before_creating_generation_pins(self):
        self.transaction.mkdir(parents=True, mode=0o700)
        evidence = self.write(self.transaction / entries[-1], "interrupted")
        with patch.object(guard.GenerationPins, "pin") as pin:
            for driver in ("deploy-production-release", "prepare-host"):
                with self.assertRaisesRegex(ValueError, "setup or ingress"):
                    guard.main(["deployment-driver", driver, str(self.root / "releases/old"), "next"])
            pin.assert_not_called()
        self.assertEqual(evidence.read_text(), "interrupted")

    def test_preflight_checks_before_helper_or_interrupted_policy_replay(self):
        pf = fixtures["load"]("prepare-legacy-upgrade")
        self.intent.unlink()
        mutation = self.write("protected/mutation.lock", mode=0o440)
        mutation.parent.chmod(0o750)
        compat = self.write("socket/mutation.lock")
        compat.parent.chmod(0o1770)
        self.transaction.mkdir(parents=True, mode=0o700)
        self.write(self.transaction / entries[1], "pending", 0o600)
        pending = self.write("updater/host-policy-pending.json", "previous image")
        host = pf.Preflight.__new__(pf.Preflight)
        host.rt, host.gid = guard, 0
        lstat = Path.lstat

        def metadata(path):
            return self.host.host_stat(lstat(mutation if path == compat else path), str(path))

        with (patch.multiple(pf, os=self.host, MUTATION=mutation, COMPAT=compat, HELPER=self.helper,
                             POLICY=self.root / "updater/host-mutation-v1"),
              patch.object(Path, "lstat", metadata), patch.object(host, "load") as load,
              guard.ExitStack() as stack, self.assertRaisesRegex(ValueError, "setup or ingress")):
            host.admission(stack)
        load.assert_not_called()
        self.assertFalse(self.helper.exists())
        self.assertEqual(pending.read_text(), "previous image")

    def test_driver_holds_existing_lock_and_refuses_missing_provisioned_lock(self):
        with guard.ExitStack() as stack:
            held, = guard.admit_host_install(stack)
            self.assertTrue(os.path.samestat(os.fstat(held), self.mutation.stat()))
            with self.mutation.open() as other, self.assertRaises(BlockingIOError):
                fcntl.flock(other, fcntl.LOCK_EX | fcntl.LOCK_NB)
        self.mutation.unlink()
        self.write("updater/host-mutation-v1/ready", "1\n")
        with guard.ExitStack() as stack, self.assertRaisesRegex(ValueError, "Missing installed"):
            guard.admit_host_install(stack)


if __name__ == "__main__":
    unittest.main()
