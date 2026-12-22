import copy
import json
from pathlib import Path
import subprocess
import unittest


class TransitionEvidenceTest(unittest.TestCase):
    def setUp(self):
        self.units = [
            {"unit": "latex-renderer-update-manager.service", "active": True},
            {"unit": "latex-renderer-update-manager.socket", "active": True},
        ]
        common = dict(boot="1" * 32, commit="a" * 40, digest="sha256:" + "b" * 64, mode="compact",
                      architecture="arm64", slot="c" * 64, policy="complete",
                      baseline=dict(tag="v1.7.4"), units=self.units)
        self.records = [
            {**common, "boot": "0" * 32, "phase": "paused", "slot": "d" * 64, "policy": "fenced",
             "before": self.units, "passiveInstall": True, "lockBusy": True, "automaticDeferred": True},
            dict(common, phase="ready", notify=True, restoredUnits=True),
            dict(common, phase="applied", data=True, render=True),
            dict(common, phase="restored", route="full-recovery", verifiedRecovery=True, advisory=True, backup=True),
            dict(common, phase="recovered", boot="2" * 32, recovery=True, notify=True, render=True),
        ]

    def check(self, records):
        result = subprocess.run([
            "jq", "-se", "--arg", "sha", "a" * 40, "--arg", "digest", "sha256:" + "b" * 64,
            "--arg", "mode", "compact", "--arg", "arch", "arm64",
            "-f", Path(__file__).with_name("transition-evidence.jq"),
        ], input="\n".join(map(json.dumps, records)), capture_output=True, text=True, timeout=5)
        self.assertIn(result.returncode, (0, 1), result.stderr)
        return result.returncode == 0

    def test_requires_the_complete_ordered_transition(self):
        self.assertTrue(self.check(self.records))
        self.assertFalse(self.check(self.records[:-1]))
        self.assertFalse(self.check(self.records[::-1]))

    def test_requires_one_candidate_transport_and_retained_slot(self):
        for index, field, value in (
            (0, "commit", "e" * 40), (1, "digest", "sha256:" + "e" * 64),
            (2, "render", False), (3, "advisory", False), (4, "notify", False),
            (0, "boot", "1" * 32), (4, "boot", "0" * 32), (3, "route", None),
            (4, "slot", "d" * 64), (4, "units", self.units[:1]),
        ):
            with self.subTest(field=field):
                records = copy.deepcopy(self.records)
                records[index][field] = value
                self.assertFalse(self.check(records))
