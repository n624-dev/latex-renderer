"""Isolated contracts for the optional installed rehearsal. No guest calls."""
import copy
import json
from pathlib import Path
from types import SimpleNamespace
import subprocess
import unittest
from unittest.mock import Mock, patch

import ingress_evidence as ci


class RestrictedIngressTest(unittest.TestCase):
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

    def test_online_success_missing_selector_and_busy_do_not_count_as_expiry(self):
        with patch.object(ci, "runtime") as guard:
            complete = guard.return_value._complete_boot_ingress
            complete.side_effect = ValueError("Nested ingress operation failed")
            ci.refuse_expired()
            complete.assert_called_once_with()
            for failure in (None, ValueError("Missing confirmed post-start runtime"), BlockingIOError()):
                complete.side_effect = failure
                with self.assertRaises((ValueError, BlockingIOError)):
                    ci.refuse_expired()

    def test_requires_fresh_boot_changed_lock_and_preserved_files_across_both_owners(self):
        first = dict(lock="a", files="b")
        second = dict(lock="c", files="b")
        state = dict(Result="exit-code", ActiveState="failed", ExecMainStatus="1", InvocationID="2")
        with (patch.object(ci, "EVIDENCE") as evidence, patch.object(ci, "sandbox") as service,
              patch.object(ci, "show", side_effect=lambda _, key: state[key]),
              patch.object(ci, "handoff") as handoff, patch.object(ci, "record") as record):
            evidence.read_text.return_value = json.dumps(dict(first, phase="ingress-retained", boot="1"))
            handoff.side_effect = [second, second]
            ci.expired(Mock())
            service.assert_called_once()
            record.assert_called_once_with("ingress-expired", stoppedRefused=True, onlineRefused=True, **second)
            record.reset_mock()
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
                 selected=True, rollback=False, proc=True, cgroup=True, candidate=True),
            dict(phase="ingress-observer", boot=common["boot"], profile="authentication-recovery",
                 proc=True, cgroup=True),
            dict(phase="ingress-retained", boot=common["boot"], runtime="confirmed-fixture",
                 files="a"*64, lock="b"*64),
            dict(phase="ingress-expired", boot="2"*32, files="a"*64, lock="c"*64,
                 stoppedRefused=True, onlineRefused=True),
        ]

        def accepted(data, name="ingress-evidence.jq"):
            check = subprocess.run([
                "jq", "-se", "--arg", "sha", common["commit"], "--arg", "digest", common["digest"],
                "--arg", "mode", "compact", "--arg", "arch", "arm64", "--arg", "baseline", "earliest",
                "--arg", "image", "ubuntu", "-f", Path(__file__).with_name(name),
            ], input="\n".join(map(json.dumps, data)), capture_output=True, text=True, timeout=5)
            self.assertIn(check.returncode, (0, 1), check.stderr)
            return check.returncode == 0

        self.assertTrue(accepted(records))
        self.assertFalse(accepted(records, "transition-evidence.jq"))
        self.assertFalse(accepted(records[:-1]))
        for index, field, value in (
                (0, "commit", "f"*40), (1, "slot", "f"*64), (2, "mode", "classic"),
                (3, "image", "debian"), (3, "rollback", None), (3, "selected", False),
                (3, "candidate", False), (4, "proc", False), (4, "cgroup", False),
                (5, "runtime", "registered"), (6, "files", "f"*64), (6, "lock", "b"*64),
                (6, "boot", common["boot"]), (6, "stoppedRefused", False), (6, "onlineRefused", False)):
            changed = copy.deepcopy(records)
            changed[index][field] = value
            with self.subTest(field=field):
                self.assertFalse(accepted(changed))
