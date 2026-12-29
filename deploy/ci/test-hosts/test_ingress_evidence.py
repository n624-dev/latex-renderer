"""Isolated contracts for the optional installed rehearsal. No guest calls."""
import copy
from contextlib import nullcontext
import hashlib
import json
from pathlib import Path
import re
from types import SimpleNamespace
import subprocess
import tempfile
import unittest
from unittest.mock import Mock, patch

import ingress_evidence as ci
import transition_failure


class RestrictedIngressTest(unittest.TestCase):
    def setUp(self):
        self.marker = self.enterContext(patch.object(ci, "STAGE"))

    def last_stage(self):
        detail = self.marker.write_text.call_args.args[0]
        self.assertIsNotNone(transition_failure.INGRESS_STAGE.fullmatch(detail), detail)
        return detail

    def test_observer_keeps_service_drop_ins_and_refuses_other_boot_commands(self):
        unit = (Path(__file__).parents[2] / "systemd" / ci.AUTH).read_text()
        extra = "ReadWritePaths=/opt/latex-renderer/generation-locks"
        source = unit + "\n[Unit]\nAfter=test.service\n[Service]\n" + extra
        profile = ci.observer_profile(source)
        self.assertIn(extra, profile)
        self.assertIn("PrivateTmp=true", profile)
        self.assertNotIn("After=test.service", profile)
        for changed in (source + "\nExecStart=", source + "\nExecStartPost=/usr/bin/true",
                        source.replace("host-boot auth", "host-boot finish"),
                        source.replace("ProtectSystem=strict", "ProtectSystem=yes"),
                        source.replace("NoNewPrivileges=true", "NoNewPrivileges=false")):
            with self.assertRaises(ValueError):
                ci.observer_profile(changed)
        installed = (Path(__file__).parents[2] / "systemd" / ci.ONLINE).read_text()
        self.assertIn("ReadWritePaths=-/etc/latex-renderer/installation-transaction",
                      ci.observer_profile(installed, ci.ONLINE))
        with self.assertRaises(ValueError):
            ci.observer_profile(unit, ci.ONLINE)

    def test_installed_profile_checks_both_fragments_link_and_effective_edges(self):
        source = Path(__file__).parents[2]
        root = "/etc/systemd/system/"
        props = {}
        for unit in (ci.TIMER, ci.ONLINE):
            props[unit] = dict(FragmentPath=root + unit, DropInPaths="", NeedDaemonReload="no",
                               LoadState="loaded", RefuseManualStart="yes", Requires="sysinit.target",
                               Wants="", Before="shutdown.target")
        props[ci.TIMER]["Before"] += " timers.target " + ci.ONLINE
        props[ci.ONLINE].update(User="root", Group="latex-renderer", ProtectSystem="strict",
                                NoNewPrivileges="yes", ReadWritePaths="-" + ci.SETTINGS + "installation-transaction")
        guard = Mock()
        guard.open_sealed.side_effect = lambda path: nullcontext((path, Path(path).name))
        guard.sha256.side_effect = lambda name: hashlib.sha256((source / "systemd" / name).read_bytes()).hexdigest()
        with (patch.object(ci, "SOURCE", source / "scripts"),
              patch.object(ci, "show", side_effect=lambda unit, key: props[unit][key]),
              patch.object(ci.os, "readlink", return_value="../" + ci.TIMER) as link):
            ci.installed_profile(guard)
            link.assert_called_once_with(root + "timers.target.wants/" + ci.TIMER)
            for unit, key, value, detail in (
                    (ci.TIMER, "FragmentPath", "/run/" + ci.TIMER, "timer-fragment"),
                    (ci.ONLINE, "DropInPaths", "override.conf", "service-dropins"),
                    (ci.TIMER, "NeedDaemonReload", "yes", "timer-stale"),
                    (ci.ONLINE, "RefuseManualStart", "no", "service-manual"),
                    (ci.ONLINE, "ReadWritePaths", ci.SETTINGS, "service-readwritepaths"),
                    (ci.TIMER, "Requires", ci.ONLINE, "timer-requires"),
                    (ci.ONLINE, "Wants", "latex-renderer-lan.service", "service-wants"),
                    (ci.ONLINE, "Before", "multi-user.target", "service-before")):
                with patch.dict(props[unit], {key: value}), self.assertRaises(ValueError):
                    ci.installed_profile(guard)
                self.assertEqual(self.last_stage(), "ingress-" + detail)
            with patch.object(guard, "sha256", return_value="changed"), self.assertRaises(ValueError):
                ci.installed_profile(guard)
            self.assertEqual(self.last_stage(), "ingress-timer-bytes")
            link.return_value = "../" + ci.ONLINE
            with self.assertRaises(ValueError):
                ci.installed_profile(guard)
            self.assertEqual(self.last_stage(), "ingress-timer-link")

    def observer(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        unit = Path(directory, ci.OBSERVER.name)
        self.enterContext(patch.object(ci, "OBSERVER", unit))
        source = Path(__file__).parents[2] / "systemd"
        service = dict(User="root", Group="latex-renderer", ProtectSystem="strict", ProtectHome="yes",
                       ReadWritePaths="-" + ci.SETTINGS + "installation-transaction", PrivateNetwork="no",
                       PrivateTmp="yes", ProtectProc="default", ProcSubset="all",
                       CapabilityBoundingSet="cap_chown cap_sys_ptrace", NoNewPrivileges="yes")
        self.assertEqual(set(service), set(ci.PROFILE_PROPERTIES))
        copy = dict(service, FragmentPath=str(unit), DropInPaths="", LoadState="loaded", NeedDaemonReload="no",
                    ActiveState="inactive", Result="success", ExecMainCode="1", ExecMainStatus="0")
        self.enterContext(patch.object(ci, "show", side_effect=lambda name, key:
                                       (copy if name == unit.name else service)[key]))
        events = []

        def systemctl(file, action, *args):
            self.assertEqual(file, "/usr/bin/systemctl")
            if action == "cat":
                return (source / args[0]).read_text()
            events.append(action)
            if action == "daemon-reload":
                self.assertTrue(unit.is_file())
                return
            self.assertEqual((action, args), ("start", (unit.name,)))
            if copy["Result"] != "success":
                raise subprocess.CalledProcessError(1, file, output="private")
            copy.update(ActiveState="active", SubState="exited")

        self.enterContext(patch.object(ci, "run", side_effect=systemctl))
        return service, copy, events

    def prepare(self):
        guard = Mock()
        guard.GenerationPins.return_value = nullcontext(Mock())
        guard.active_node.return_value = ("/node", None)
        with patch.object(ci, "installed_profile") as installed:
            ci.prepare_observer(guard)
            installed.assert_called_once_with(guard)
        return ci.observer_command("/node")

    def test_no_manager_reload_during_listener_observation_or_stale_success(self):
        _, props, events = self.observer()
        command = self.prepare()
        self.assertEqual(events, ["daemon-reload"])
        self.assertEqual(self.last_stage(), "ingress-listener")
        driver = Path(__file__).with_name("ingress-fixture.mjs").read_text()
        self.assertLess(driver.index('python, "prepare-observer"'), driver.index('"start", unit'))
        self.assertLess(driver.index('"start", unit'), driver.index('python, "access", rollback'))
        events.append("listener")
        ci.sandbox(command, ci.ONLINE)
        self.assertEqual(events, ["daemon-reload", "listener", "start"])
        self.assertIn("StandardOutput=null\nStandardError=null", ci.OBSERVER.read_text())
        with self.assertRaises(ValueError):
            ci.sandbox(command, ci.ONLINE)
        self.assertEqual(self.last_stage(), "ingress-observer-inactive")
        props["ActiveState"] = "inactive"
        for override, detail in ((dict(DropInPaths="unexpected"), "dropins"), (dict(NeedDaemonReload="yes"), "stale"),
                                 (dict(FragmentPath="other"), "fragment"), (dict(LoadState="not-found"), "loaded")):
            with patch.dict(props, override), self.assertRaises(ValueError):
                ci.sandbox(command, ci.ONLINE)
            self.assertEqual(self.last_stage(), "ingress-observer-" + detail)
        with self.assertRaises(ValueError):
            ci.sandbox(ci.observer_command("/different"), ci.ONLINE)
        self.assertEqual(self.last_stage(), "ingress-observer-bytes")
        self.assertEqual(events, ["daemon-reload", "listener", "start"])

    def test_each_effective_property_is_required_before_and_after_start(self):
        service, props, events = self.observer()
        command = self.prepare()
        for key in service:
            with patch.dict(props, {key: "changed"}), self.assertRaises(ValueError):
                ci.sandbox(command, ci.ONLINE)
            self.assertEqual(self.last_stage(), "ingress-before-" + key.lower())
            with (patch.dict(service, {key: ""}), patch.dict(props, {key: ""}), self.assertRaises(ValueError)):
                ci.sandbox(command, ci.ONLINE)
        self.assertEqual(events, ["daemon-reload"])
        with patch.object(ci, "show", side_effect=lambda name, key:
                          "changed" if props["ActiveState"] == "active" and name == ci.ONLINE and key == "PrivateTmp"
                          else (props if name == ci.OBSERVER.name else service)[key]):
            with self.assertRaises(ValueError):
                ci.sandbox(command, ci.ONLINE)
        self.assertEqual(self.last_stage(), "ingress-after-privatetmp")
        self.assertEqual(events, ["daemon-reload", "start"])

    def test_observer_start_and_access_failures_only_report_fixed_stages(self):
        _, props, _ = self.observer()
        command = self.prepare()
        script = Path(__file__).with_name("ingress-access.mjs").read_text()
        self.assertEqual(set(re.findall(r'(?:stage|service)\("([a-z-]+)"\)', script)), set(ci.ACCESS_STAGES))
        self.assertIn(",".join(ci.ACCESS_STAGES), command)
        props.update(Result="exit-code")
        for code, stage in enumerate(ci.ACCESS_STAGES, ci.ACCESS_BASE):
            props.update(ExecMainStatus=str(code))
            with self.assertRaises(subprocess.CalledProcessError):
                ci.sandbox(command, ci.ONLINE)
            self.assertEqual(self.last_stage(), "ingress-access-" + stage)
        for status, result, detail in (("203", "exit-code", "start"), ("1", "exit-code", "access"),
                                       ("40", "signal", "start"), ("private", "exit-code", "start")):
            props.update(ExecMainStatus=status, Result=result)
            with self.assertRaises(subprocess.CalledProcessError):
                ci.sandbox(command, ci.ONLINE)
            self.assertEqual(self.last_stage(), "ingress-observer-" + detail)

    def test_auth_diagnostic_prepares_its_own_copy_only_on_the_new_boot(self):
        _, _, events = self.observer()
        ci.sandbox("diagnostic")
        self.assertEqual(events, ["daemon-reload", "start"])
        self.assertIn("ExecStart=\nExecStart=diagnostic", ci.OBSERVER.read_text())
        with self.assertRaises(FileExistsError):
            ci.sandbox("diagnostic")
        self.assertEqual(self.last_stage(), "ingress-observer-create")
        self.assertEqual(events, ["daemon-reload", "start"])

    def test_collector_restricts_ingress_failure_detail_on_both_boots(self):
        with (patch.object(transition_failure, "Path", return_value=self.marker),
              patch.object(transition_failure, "output", return_value="")):
            for phase in ("apply", "ingress-expiry"):
                for detail in ("ingress-service-fragment", "ingress-after-capabilityboundingset",
                               "ingress-observer-start", "ingress-access-compare-sample"):
                    self.marker.read_text.return_value = detail
                    record = json.loads(transition_failure.collect(phase, 1))
                    self.assertEqual(record["stage"], phase + "/" + detail)
                for detail in ("ingress-access-private", "ingress-observer-/home", "ingress-secret"):
                    self.marker.read_text.return_value = detail
                    self.assertEqual(json.loads(transition_failure.collect(phase, 1))["stage"], phase)

    def test_requires_real_timer_after_boot_and_specific_handoff_refusal(self):
        props = {(ci.ONLINE, "ActiveState"): "failed", (ci.ONLINE, "Result"): "exit-code",
                 (ci.ONLINE, "After"): "multi-user.target " + ci.AUTH,
                 (ci.TIMER, "Triggers"): ci.ONLINE, (ci.ONLINE, "TriggeredBy"): ci.TIMER,
                 (ci.ONLINE, "ExecMainStatus"): "78", (ci.ONLINE, "ExecMainStartTimestampMonotonic"): "300",
                 (ci.TIMER, "LastTriggerUSecMonotonic"): "100", (ci.TIMER, "ActiveState"): "active",
                 (ci.TIMER, "SubState"): "elapsed", ("multi-user.target", "ActiveEnterTimestampMonotonic"): "200"}
        with (patch.object(ci, "installed_profile") as profile,
              patch.object(ci, "show", side_effect=lambda unit, key: props[unit, key])):
            self.assertEqual(ci.scheduled_refusal(None)["status"], 78)
            profile.assert_called_once_with(None)
            timer = (ci.TIMER, "SubState")
            with (patch.dict(props, {timer: "running"}),
                  patch.object(ci.time, "sleep", side_effect=lambda _: props.update({timer: "elapsed"})) as sleep):
                self.assertEqual(ci.scheduled_refusal(None)["status"], 78)
                sleep.assert_called_once_with(1)
            for unit, key, value in (
                    (ci.TIMER, "LastTriggerUSecMonotonic", "0"), (ci.TIMER, "SubState", "waiting"),
                    (ci.TIMER, "LastTriggerUSecMonotonic", "301"), (ci.ONLINE, "TriggeredBy", ""),
                    (ci.TIMER, "Triggers", ci.AUTH), (ci.ONLINE, "After", ci.AUTH),
                    (ci.ONLINE, "ExecMainStatus", "1"), (ci.ONLINE, "ExecMainStatus", "75"),
                    (ci.ONLINE, "Result", "timeout"), (ci.ONLINE, "ExecMainStartTimestampMonotonic", "199")):
                with patch.dict(props, {(unit, key): value}), self.assertRaises(ValueError):
                    ci.scheduled_refusal(None)
            with (patch.dict(props, {(ci.ONLINE, "ActiveState"): "inactive"}),
                  patch.object(ci.time, "monotonic", side_effect=[0, 146]), self.assertRaises(ValueError)):
                ci.scheduled_refusal(None)

    def test_controller_cannot_gain_the_candidate_parent(self):
        paths = "/run/latex-renderer /var/lib/latex-renderer/update-manager"
        values = dict(User="latex-renderer-update", ProtectSystem="strict", ReadWritePaths=paths)
        with patch.object(ci, "show", side_effect=lambda _, key: values[key]):
            ci.check_controller()
            for extra in ("/run", "/etc/latex-renderer", "/run/latex-renderer-ingress-candidate-49152"):
                values["ReadWritePaths"] = paths + " " + extra
                with self.assertRaises(ValueError):
                    ci.check_controller()

    def test_helper_uses_installed_transient_profile_and_fixed_entry(self):
        source = (Path(__file__).parents[2] / "scripts/update-manager-helper-launcher.sh").read_text()
        auth = (Path(__file__).parents[2] / "systemd" / ci.AUTH).read_text()
        unset = "--property=" + next(line for line in auth.splitlines() if line.startswith("UnsetEnvironment="))
        command = ci.helper_command(source, unset)
        self.assertEqual(command[0], "/usr/bin/systemd-run")
        self.assertIn("--property=KillMode=control-group", command)
        self.assertIn("--property=RuntimeMaxSec=2h", command)
        self.assertEqual(command[10:-1], [*ci.PYTHON, "-c"])
        self.assertIn("['helper']()", command[-1])
        for value in (source + " other", source.replace("updater-helper", "updater-controller"),
                      source.replace("--pipe", "--pipe --scope"), source.replace("2h", "3h"),
                      source.replace("NODE_OPTIONS ", ""), source.replace("/usr/bin/python3", "/usr/local/bin/python3")):
            with self.assertRaises(ValueError):
                ci.helper_command(value, unset)

    def test_both_trees_require_every_reviewed_guard_byte(self):
        expected = {name: "a" * 64 for name in ci.GUARDS}
        for root in ("/selected", "/rollback"):
            prefix = root + "/deploy/scripts/"
            tree = SimpleNamespace(root=root, digests={prefix + k: v for k, v in expected.items()})
            self.assertTrue(ci.compatible(tree, expected))
            for name in ci.GUARDS:
                key = prefix + name
                tree.digests.pop(key)
                self.assertFalse(ci.compatible(tree, expected))
                tree.digests[key] = "b" * 64
                self.assertFalse(ci.compatible(tree, expected))
                tree.digests[key] = expected[name]

    def test_helper_requires_installed_update_refusal_before_the_noop_probe(self):
        guard = Mock(APP="/opt/latex-renderer")
        release = guard.APP + "/releases/v1.13.0-" + "a"*12
        guard.open_sealed.return_value = nullcontext((release, 7))
        guard.admission_locks.return_value = (8, 9)
        pins = Mock()
        guard.GenerationPins.return_value = nullcontext(pins)
        guard.selected_slot.return_value.root = "/slots/" + "c"*64
        guard._update_pair.return_value = ("nginx", "record")
        guard.active_node.return_value = ("node", None)
        applied = dict(phase="applied", commit="a"*40, slot="c"*64, baseline=dict(tag="v1.7.4", commit="b"*40))
        with (patch.object(ci, "runtime", return_value=guard), patch.object(ci, "EVIDENCE") as evidence,
              patch.object(ci, "run") as probe):
            evidence.read_text.return_value = json.dumps(applied)
            for reason in ("host-unproven", "verified", "verification-failed", None):
                guard._apply_update_ingress.return_value = reason
                with self.assertRaises(ValueError):
                    ci.helper()
                guard._run_nested_ingress.assert_not_called()
                probe.assert_not_called()
            guard._apply_update_ingress.return_value = "rollback-incompatible"
            ci.helper()
            guard._apply_update_ingress.assert_called_with(
                pins, guard.check_code_tree.return_value, "1.13.0", ("nginx", "record"), guard.selected_slot.return_value)
            guard._run_nested_ingress.assert_called_once_with(pins, guard.IngressOperation.APPLY, release)
            probe.assert_called_once()

    def test_only_the_typed_continuity_refusal_counts_in_the_diagnostic(self):
        class Expired(ValueError):
            pass

        with patch.object(ci, "runtime") as guard:
            guard.return_value._ExpiredIngress = Expired
            complete = guard.return_value._complete_boot_ingress
            complete.side_effect = Expired("Expired or changed ingress handoff")
            ci.refuse_expired()
            complete.assert_called_once_with()
            for failure in (None, ValueError("Missing confirmed post-start runtime"), BlockingIOError(),
                            ValueError("Nested ingress operation failed"), ValueError("Expired or changed ingress handoff")):
                complete.side_effect = failure
                with self.assertRaises((ValueError, BlockingIOError)):
                    ci.refuse_expired()

    def test_requires_fresh_boot_changed_lock_and_preserved_files_across_both_owners(self):
        first = dict(lock="a", files="b")
        second = dict(lock="c", files="b")
        state = dict(Result="exit-code", ActiveState="failed", ExecMainStatus="1", InvocationID="2")
        with (patch.object(ci, "EVIDENCE") as evidence, patch.object(ci, "sandbox") as service,
              patch.object(ci, "scheduled_refusal", return_value=dict(status=78)) as scheduled,
              patch.object(ci, "show", side_effect=lambda _, key: state[key]),
              patch.object(ci, "handoff") as handoff, patch.object(ci, "record") as record):
            evidence.read_text.return_value = json.dumps(dict(first, phase="ingress-retained", boot="1"))
            handoff.side_effect = [second, second]
            guard = Mock()
            ci.expired(guard)
            scheduled.assert_called_once_with(guard)
            service.assert_called_once()
            self.assertIn("['refuse_expired']()", service.call_args.args[0])
            record.assert_called_once_with("ingress-expired", stoppedRefused=True, onlineRefused=True,
                                           diagnosticRefused=True, status=78, **second)
            record.reset_mock()
            for check in (scheduled, service):
                handoff.side_effect = [second, second]
                check.side_effect = ValueError("Missing refusal")
                with self.assertRaises(ValueError):
                    ci.expired(guard)
                check.side_effect = None
                record.assert_not_called()
            for boot, result, before, after in (
                    ("1", "exit-code", second, second), ("2", "success", second, second),
                    ("2", "exit-code", first, first), ("2", "exit-code", dict(second, files="x"), second),
                    ("2", "exit-code", second, dict(second, files="x"))):
                handoff.side_effect = [before, after]
                state.update(InvocationID=boot, Result=result)
                with self.assertRaises(ValueError):
                    ci.expired(Mock())
                record.assert_not_called()

    def test_separate_evidence_contract_fails_closed(self):
        common = dict(boot="1"*32, commit="a"*40, digest="sha256:"+"b"*64, mode="compact",
                      architecture="arm64", slot="c"*64, policy="complete", baseline=dict(tag="v1.7.4"))
        records = [
            dict(common, phase="paused", boot="0"*32), dict(common, phase="ready"),
            dict(common, phase="applied", data=True, render=True),
            dict(phase="ingress-helper", boot=common["boot"], runtime="registered", image="ubuntu", controller="strict",
                 selected=True, rollback=False, proc=True, cgroup=True, candidate=True,
                 updateRefusal="rollback-incompatible"),
            dict(phase="ingress-observer", boot=common["boot"], profile="completion-copy",
                 proc=True, cgroup=True),
            dict(phase="ingress-retained", boot=common["boot"], runtime="confirmed-fixture",
                 files="a"*64, lock="b"*64),
            dict(phase="ingress-expired", boot="2"*32, files="a"*64, lock="c"*64,
                 stoppedRefused=True, onlineRefused=True, diagnosticRefused=True,
                 service=ci.ONLINE, timer=ci.TIMER, afterTarget=True, status=78),
        ]

        def accepted(data, name="ingress-evidence.jq"):
            check = subprocess.run([
                "jq", "-se", "--arg", "sha", common["commit"], "--arg", "digest", common["digest"],
                "--arg", "mode", "compact", "--arg", "arch", "arm64", "--arg", "baseline", "earliest",
                "--arg", "image", "ubuntu",
                "-f", Path(__file__).with_name(name),
            ], input="\n".join(map(json.dumps, data)), capture_output=True, text=True, timeout=5)
            self.assertIn(check.returncode, (0, 1), check.stderr)
            return check.returncode == 0

        self.assertTrue(accepted(records))
        for field in ("timer", "service", "afterTarget", "status", "diagnosticRefused"):
            changed = copy.deepcopy(records)
            del changed[6][field]
            self.assertFalse(accepted(changed))
        self.assertFalse(accepted(records, "transition-evidence.jq"))
        self.assertFalse(accepted(records[:-1]))
        for index, field, value in (
                (0, "commit", "f"*40), (1, "slot", "f"*64), (2, "mode", "classic"),
                (3, "image", "debian"), (3, "rollback", None), (3, "selected", False),
                (3, "updateRefusal", None), (3, "updateRefusal", "verified"),
                (3, "candidate", False), (4, "proc", False), (4, "cgroup", False),
                (4, "profile", "authentication-recovery"), (6, "status", 1), (6, "status", 75),
                (6, "afterTarget", False), (6, "diagnosticRefused", False),
                (5, "runtime", "registered"), (6, "files", "f"*64), (6, "lock", "b"*64),
                (6, "boot", common["boot"]), (6, "stoppedRefused", False), (6, "onlineRefused", False)):
            changed = copy.deepcopy(records)
            changed[index][field] = value
            with self.subTest(field=field):
                self.assertFalse(accepted(changed))
