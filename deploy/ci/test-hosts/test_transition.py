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
             "before": self.units, "passiveInstall": True, "lockBusy": True, "installedLatest": "up-to-date", "managedLatest": "unavailable"},
            dict(common, phase="ready", notify=True, restoredUnits=True),
            dict(common, phase="applied", data=True, render=True),
            dict(common, phase="restored", route="full-recovery", verifiedRecovery=True, advisory=True, backup=True),
            dict(common, phase="recovered", boot="2" * 32, recovery=True, notify=True, render=True),
        ]

    def check(self, records, baseline="earliest"):
        result = subprocess.run([
            "jq", "-se", "--arg", "sha", "a" * 40, "--arg", "digest", "sha256:" + "b" * 64,
            "--arg", "mode", "compact", "--arg", "arch", "arm64", "--arg", "baseline", baseline,
            "-f", Path(__file__).with_name("transition-evidence.jq"),
        ], input="\n".join(map(json.dumps, records)), capture_output=True, text=True, timeout=5)
        self.assertIn(result.returncode, (0, 1), result.stderr)
        return result.returncode == 0

    def test_requires_the_complete_ordered_transition(self):
        self.assertTrue(self.check(self.records))
        self.assertFalse(self.check(self.records[:-1]))
        self.assertFalse(self.check(self.records[::-1]))

    def test_requires_the_selected_published_baseline(self):
        self.assertFalse(self.check(self.records, "latest"))
        records = [{**record, "baseline": dict(tag="v" + ".".join("178"))} for record in self.records]
        self.assertTrue(self.check(records, "latest"))
        self.assertFalse(self.check(records))

    def test_requires_one_candidate_transport_and_retained_slot(self):
        for index, field, value in (
            (0, "installedLatest", "started"), (0, "managedLatest", "up-to-date"),
            (0, "commit", "e" * 40), (1, "digest", "sha256:" + "e" * 64),
            (2, "render", False), (3, "advisory", False), (4, "notify", False),
            (0, "boot", "1" * 32), (4, "boot", "0" * 32), (3, "route", None),
            (4, "slot", "d" * 64), (4, "units", self.units[:1]),
        ):
            with self.subTest(field=field):
                records = copy.deepcopy(self.records)
                records[index][field] = value
                self.assertFalse(self.check(records))


class TransitionFailureTest(unittest.TestCase):
    def test_bounded_unit_results_and_redacted_journal(self):
        import transition_failure
        from unittest.mock import patch

        units = "Id=latex-renderer-worker.service\nActiveState=failed\nResult=exit-code\nExecMainStatus=75"
        lines = ["x" * 800] * 40 + [
            "path /home/runner/work/transition",
            "Authorization: Bearer private",
            "token=private",
            "ghp_private",
            "f" * 64,
            "service exited with status 75",
        ]
        with patch.object(transition_failure, "output", side_effect=[units, "\n".join(lines)]) as output:
            line = transition_failure.collect("provision", 75)
        self.assertLessEqual(len(line.encode()), 16383)
        self.assertIn("latex-renderer-*", output.call_args.args)
        record = json.loads(line)
        self.assertEqual(record["stage"], "provision")
        self.assertEqual(record["status"], 75)
        self.assertEqual(record["units"][0]["Result"], "exit-code")
        self.assertEqual(record["journal"][-1], lines[-1])
        for value in ("/home", "runner", "private", "f" * 64):
            self.assertNotIn(value, line)

    def test_bounds_and_redacts_the_newest_logs(self):
        import os
        import tempfile
        import transition_failure

        with tempfile.TemporaryDirectory(dir=os.environ["TMPDIR"]) as temp:
            root = Path(temp)
            operations = root / "latex-renderer-image-manager/operations"
            operations.mkdir(parents=True)
            for index in range(6):
                path = operations / f"imgop_{index}.log"
                path.write_text("token=private\n" + "line of output\n" * 2_000 + f"end {index}\ntoken=private\n")
                os.utime(path, (index, index))
            text = transition_failure.logs(root)
        self.assertLessEqual(len(text), 24_000)
        self.assertIn("end 5", text)
        self.assertNotIn("imgop_0", text)
        self.assertNotIn("private", text)

    def test_keeps_completed_phases_and_exit_status_before_cleanup(self):
        import os
        import tempfile

        with tempfile.TemporaryDirectory(dir=os.environ["TMPDIR"]) as root:
            result = subprocess.run([
                "bash", "-c", """
                timeout() {
                    shift 3
                    case "$1" in
                        build) stage=apply; return 75 ;;
                        exec)
                            if [[ $2 == -i ]]; then
                                printf '%s\\n' '{"phase":"failed","stage":"apply/rollback","status":75}'
                            else
                                printf '%s\\n' '{"phase":"paused"}' '{"phase":"ready"}' '{"phase":"applied"}'
                            fi ;;
                        rm) cp "$RUNNER_TEMP/transition.jsonl" "$RUNNER_TEMP/at-cleanup" ;;
                    esac
                }
                source "$0"
                """, Path(__file__).with_name("container-restart.sh"), "debian",
                "debian@sha256:" + "a" * 64, "compact",
            ], env=dict(os.environ, RUNNER_TEMP=root, RUNNER_ENVIRONMENT="github-hosted", GITHUB_ACTIONS="true"),
               timeout=5, capture_output=True, text=True)
            self.assertEqual(result.returncode, 75, result.stderr)
            lines = (Path(root) / "at-cleanup").read_text().splitlines()
            records = list(map(json.loads, lines))
            self.assertEqual([r["phase"] for r in records], ["paused", "ready", "applied", "failed"])
            self.assertEqual(records[-1]["status"], 75)
