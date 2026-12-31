"""Contract fixtures only. No guest, listener, installed command or credential."""
import base64
from copy import deepcopy
from email.message import Message
from itertools import product
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import Mock, patch

import hostname_acceptance as ci
import hostname_client as wire

ROOT = Path(__file__).resolve().parent
BRANCH = "repo/.github/workflows/server-update-validation.yml@refs/heads/review"


def dialogue(change):
    current, target, verb, status = ((ci.BEFORE, ci.AFTER, "CHANGE", "changed") if change else
                                     (ci.AFTER, ci.BEFORE, "RETURN", "returned"))
    details = [f"Switch from {current} to {target}. Check DNS, the certificate and any OIDC callbacks for both names.",
               "Network exposure  lan", "The operation ID is " + "d" * 48 + "."]
    return [
        *(["Enter the new HTTPS origin including any nondefault port. Input is hidden."] if change else []),
        *details,
        *([] if change else [f"Saved origin {target} will be replaced or removed."]),
        "Apply stops the fixed service set, validates existing credentials/owner and recovers failures. "
        "No credentials are collected here.",
        f"To approve, type {verb} {target} " + "a" * 12,
        f"By 2030-01-01T00:01:00.000Z, open {target} from the intended network. Sign in as the same owner "
        "with each method in separate private sessions. Then open the GET address.",
        "Password  " + target + "/login/",
        "GET " + target + ci.ME,
        *details,
        "Sign-in and owner  password  GET " + target + ci.ME + "  200",
        "To approve, type COMMIT " + target + " " + "b" * 12,
        "Changes applied. Sign in and test a render.",
        json.dumps(dict(ok=True, format=1, status=status)),
    ]


class TerminalTest(unittest.TestCase):
    def decide(self, change, lines, seen=None, now=1893456000):
        tty = Mock(deadline=float("inf"))
        tty.line.side_effect = lines
        self.actions = []
        tty.answer.side_effect = self.actions.append
        with (patch.object(ci.time, "time", return_value=now),
              patch.object(ci.time, "monotonic_ns", side_effect=[0, 41_000_000])):
            return ci.decide(tty, "change" if change else "return", lambda: self.actions.append("owner"),
                             set() if seen is None else seen)

    def test_two_exact_reviews_and_no_supplied_return_destination(self):
        for change in (True, False):
            self.assertEqual(self.decide(change, dialogue(change)), ("d" * 48, 41))
            target = ci.AFTER if change else ci.BEFORE
            self.assertEqual(self.actions, [
                *([target] if change else []), ("CHANGE " if change else "RETURN ") + target + " " + "a" * 12,
                "owner", "COMMIT " + target + " " + "b" * 12,
            ])

    def test_plan_failures_only_expose_fixed_stage_and_cli_class(self):
        for index, stage in enumerate(("input", "plan", "plan-scope", "plan-generation", "plan-warning", "approval")):
            for code, detail in (("HOSTNAME_METHODS_UNPROVEN", "methods-unproven"),
                                 ("RETURN_TERMINAL_REQUIRED", "terminal-required"),
                                 ("OPERATION_FAILED", "operation-failed"),
                                 ("RECOVERY_REQUIRED", "recovery-required"),
                                 ("private", "unknown-error")):
                lines = dialogue(True)
                lines[index] = json.dumps(dict(format=1, ok=False, error=dict(code=code, message="private")))
                with self.subTest(stage=stage, code=code), self.assertRaises(ValueError):
                    self.decide(True, lines)
                self.assertEqual(ci.STAGE, "hostname-change-" + stage + "-" + detail)
                self.assertEqual(self.actions, [ci.AFTER] if index else [])
        for bad in ("private", "{private", '{"format":true,"ok":false,"error":{"code":"OPERATION_FAILED"}}'):
            with self.assertRaises(ValueError):
                self.decide(True, [bad])
            self.assertEqual(ci.STAGE, "hostname-change-input" + ("-unexpected-output" if bad.startswith("{") else ""))
            self.assertEqual(self.actions, [])

    def test_failed_plan_probes_once_after_terminal_and_never_accepts_output_as_evidence(self):
        phase = "hostname-change"
        error = json.dumps(dict(format=1, ok=False, error=dict(code="OPERATION_FAILED", message="private")))
        for result, detail in (({"stage": "snapshot"}, "snapshot"), ({"stage": "recovery"}, "recovery"),
                               ({"stage": "reader-publication"}, "reader-publication"),
                               ({"stage": "reader-dropins"}, "reader-dropins"),
                               ({"stage": "reader-controller"}, "reader-controller"),
                               ({"stage": "not-reproduced"}, "not-reproduced"),
                               ({"stage": "private"}, "unavailable"),
                               ({"stage": "owner", "value": "private"}, "unavailable"),
                               (subprocess.TimeoutExpired("private", 100), "unavailable")):
            action = Mock(side_effect=[result, {}])
            with (self.subTest(detail=detail), self.assertRaisesRegex(ValueError, "^Hostname terminal failed$"),
                  ci.credentials(action, Mock()), ci.diagnose_plan(action, phase)):
                try:
                    self.decide(True, [dialogue(True)[0], error])
                finally:
                    action.assert_not_called()
            self.assertEqual([call.args for call in action.call_args_list], [("diagnose-plan",), ("revoke",)])
            self.assertEqual(ci.STAGE, phase + "-plan-operation-failed-" + detail)
            self.assertEqual(self.actions, [ci.AFTER])

    def test_activation_failure_only_reads_fixed_stage_and_preserves_rejection(self):
        for result in ("readers", "stop", "health", "config", "listen", "probe", "armed", "ready",
                       "routes-review", "routes-resample-listener", "routes-journal-match", "routes-snapshot-read",
                       "routes-health-leaf-read", "routes-health-peer-match", "routes-health-call-error",
                       "routes-health-body-aborted", "routes-deadline", "routes-cancelled",
                       "routes-gateway-response", "routes-host-tls", "routes-private", "routes-health-request-private",
                       "private", subprocess.CalledProcessError(1, "private")):
            action = Mock(side_effect=[result, {}])
            lines = dialogue(True)
            lines[6] = json.dumps(dict(format=1, ok=False, error=dict(code="OPERATION_FAILED", message="private")))
            with (self.assertRaisesRegex(ValueError, "^Hostname terminal failed$"),
                  ci.credentials(action, Mock()), ci.diagnose_plan(action, "hostname-change")):
                self.decide(True, lines)
            detail = result if isinstance(result, str) and "private" not in result else "unavailable"
            self.assertEqual(ci.STAGE, "hostname-change-activation-operation-failed-" + detail)
            self.assertEqual([call.args for call in action.call_args_list], [("activation-stage",), ("revoke",)])
            self.assertEqual(self.actions, [ci.AFTER, "CHANGE " + ci.AFTER + " " + "a" * 12])

    def test_no_second_inspection_for_success_other_errors_or_partial_plan(self):
        action = Mock()
        with ci.diagnose_plan(action, "hostname-change"):
            self.decide(True, dialogue(True))
        for index, code in ((0, "OPERATION_FAILED"), (1, "RECOVERY_REQUIRED"), (2, "OPERATION_FAILED")):
            lines = dialogue(True)
            lines[index] = json.dumps(dict(format=1, ok=False, error=dict(code=code)))
            with self.assertRaises(ValueError), ci.diagnose_plan(action, "hostname-change"):
                self.decide(True, lines)
        action.assert_not_called()

    def test_terminal_eof_and_timeout_do_not_advance_the_plan(self):
        for chunk, detail in ((b"", "eof"), (OSError(ci.errno.EIO, "private"), "eof"),
                              (OSError(ci.errno.EBADF, "private"), "read-failed"), (None, "timeout")):
            with (patch.object(ci.select, "select", return_value=([7] if chunk is not None else [], [], [])),
                  patch.object(ci.os, "read", side_effect=[chunk]), patch.object(ci.os, "write") as write,
                  self.assertRaises(ValueError)):
                ci.decide(ci.Terminal(7), "change", Mock(), set())
            self.assertEqual(ci.STAGE, "hostname-change-input-" + detail)
            write.assert_not_called()

    def test_input_and_approval_write_failures_do_not_send_another_answer(self):
        lines = dialogue(True)
        for chunks, writes, stage in (([lines[0]], [OSError(ci.errno.EIO, "private")], "input-answer-write-failed"),
                                      ([lines[0], "\n".join(lines[1:6])], [len(ci.AFTER) + 1, 0], "approval-short-write")):
            with (patch.object(ci.select, "select", return_value=([7], [], [])),
                  patch.object(ci.os, "read", side_effect=[(chunk + "\n").encode() for chunk in chunks]),
                  patch.object(ci.os, "write", side_effect=writes) as write, self.assertRaises(ValueError)):
                ci.decide(ci.Terminal(7), "change", Mock(), set())
            self.assertEqual(ci.STAGE, "hostname-change-" + stage)
            self.assertEqual(write.call_count, len(writes))

    def test_unexpected_terminal_exit_is_fatal_and_redacted(self):
        for status, detail in ((4, "unexpected-status"), (-9, "signal"),
                               (subprocess.TimeoutExpired("private", 30), "timeout")):
            with (patch.object(ci, "STAGE", "hostname-change"),
                  patch.object(ci.os, "openpty", return_value=(7, 8)), patch.object(ci.os, "close"),
                  patch.object(ci.subprocess, "Popen") as launch):
                child = launch.return_value.__enter__.return_value
                child.wait.side_effect = [status]
                with self.assertRaises(ValueError), ci.terminal("private", "change", None):
                    pass
                self.assertEqual(ci.STAGE, "hostname-change-terminal-exit-" + detail)
                child.wait.assert_called_once_with(timeout=30)

    def test_no_commit_on_mismatch_replay_missing_or_extra_sign_in_and_expiry(self):
        for index, replacement in ((1, "other origin"), (2, "Network exposure  internet"),
                                   (7, "OIDC  " + ci.AFTER + "/auth/oidc/start"),
                                   (8, "GET " + ci.AFTER + "/admin/v1/me"),
                                   (10, "Network exposure  local"), (11, "The operation ID is " + "c"*48 + "."),
                                   (12, "Sign-in and owner  password  GET " + ci.AFTER + ci.ME + "  304"),
                                   (13, "To approve, type COMMIT " + ci.AFTER + " " + "a"*12)):
            lines = dialogue(True)
            lines[index] = replacement
            with self.subTest(index=index), self.assertRaises(ValueError):
                self.decide(True, lines)
            self.assertNotIn("COMMIT", " ".join(self.actions))
        for now in (1893456060, 1893455759):
            with self.assertRaises(ValueError):
                self.decide(False, dialogue(False), now=now)
            self.assertNotIn("owner", self.actions)
        with self.assertRaises(ValueError):
            self.decide(False, dialogue(False), {"d"*48})
        with self.assertRaises(ValueError):
            self.decide(True, dialogue(True)[:-1] + ['{"ok":false}'])

    def test_branch_and_host_guards(self):
        name = "stage0-host-12345678-1234-1234-1234-123456789abc"
        env = dict(RUNNER_ENVIRONMENT="github-hosted", GITHUB_ACTIONS="true", GITHUB_REF="refs/heads/review",
                   GITHUB_WORKFLOW_REF=BRANCH, GITHUB_RUN_ID="1", GITHUB_RUN_ATTEMPT="2",
                   HOSTNAME_ACCEPTANCE="true", INGRESS_REHEARSAL="true")
        ci.guard(env, name)
        for key in env:
            with self.subTest(key=key), self.assertRaises(ValueError):
                ci.guard(dict(env, **{key: "false"}), name)
        with self.assertRaises(ValueError):
            ci.guard(env, "ordinary")

    def test_dual_mismatch_cannot_prompt_and_expiry_requires_a_real_deadline(self):
        lines = dialogue(True)
        lines[12] = lines[12].replace("password ", "password, oidc ")
        lines.insert(8, "OIDC  " + ci.AFTER + "/auth/oidc/start")
        failure = json.dumps(dict(format=1, ok=False, error=dict(code="OPERATION_FAILED")))
        for case, count in (("wrong-owner", 10), ("expired", 15)):
            for end, last in ((1893456061, failure), (1893456059, failure),
                              (1893456061, '{"format":1,"ok":true}')):
                tty = Mock(deadline=float("inf"))
                tty.line.side_effect = lines[:count] + [last]
                login = Mock()
                times = [1893456000] * (2 if case == "wrong-owner" else 3) + [end]
                with patch.object(ci.time, "time", side_effect=times):
                    if end > 1893456060 and last == failure:
                        self.assertEqual(ci.decide(tty, "change", login, set(), True, case), ("d"*48, None))
                    else:
                        with self.assertRaises(ValueError):
                            ci.decide(tty, "change", login, set(), True, case)
                login.assert_called_once()
                self.assertEqual(ci.STAGE, "dual-" + case + "-confirmation")
                self.assertEqual(tty.answer.call_count, 2)
        tty = Mock(deadline=float("inf"))
        tty.line.side_effect = lines
        with patch.object(ci.time, "time", return_value=1893456000), self.assertRaises(ValueError):
            ci.decide(tty, "change", Mock(), set(), True, "wrong-owner")
        self.assertEqual(tty.answer.call_count, 2)


class ProvisionTest(unittest.TestCase):
    def test_guest_failure_requires_exact_command_specific_diagnostic(self):
        for command, label, expected in (
                ("dual", "dual-link-second-owner", "dual-link-second-owner"), ("dual", "dual-secret", "dual-secret"),
                ("activate", "activate-restart", "activate-restart"), ("activate", "dual-link", "activate"),
                ("dual", "private", "dual")):
            output = json.dumps({"failed": label}, separators=(",", ":")).encode()
            action = Mock(side_effect=subprocess.CalledProcessError(1, "private", output=output))
            with self.assertRaises(subprocess.CalledProcessError):
                ci.provision_action(action, command)
            self.assertEqual(ci.STAGE, "provision-" + expected)
            action.assert_called_once_with(command)

    def test_provider_ready_accepts_one_split_line_and_closes_with_separate_ticket(self):
        tickets = [c * 43 for c in "abcd"]
        stop = "z" * 43
        line = json.dumps(dict(tickets=tickets, stop=stop), separators=(",", ":")).encode() + b"\n"
        release = "/opt/latex-renderer/releases/fixture"
        issuer = Mock()
        with (patch.object(ci.subprocess, "Popen") as launch,
              patch.object(ci.select, "select", return_value=([7], [], []))):
            child = launch.return_value.__enter__.return_value
            child.stdout.read1.side_effect = [line[:32], line[32:]]
            child.poll.side_effect = [None, 0]
            child.wait.return_value = 0
            with ci.provider("guest", "172.17.0.2 172.17.0.1", issuer, release) as received:
                self.assertEqual(list(received), tickets)
            launch.assert_called_once_with(
                [ci.DOCKER, "exec", "-i", "--user", "0", "--workdir", release, "guest",
                 "/usr/sbin/runuser", "-u", "latex-renderer", "--",
                 "/usr/local/bin/node", "--input-type=module", "-", "172.17.0.2", "172.17.0.1"],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=ci.ENV)
            child.stdin.write.assert_called_once_with((ROOT / "hostname-provider.mjs").read_bytes())
            child.stdin.close.assert_called_once_with()
            issuer.request.assert_called_once_with("/close", 204, data={}, headers={"Authorization": "Bearer " + stop})
            child.wait.assert_called_once_with(timeout=10)
            child.kill.assert_not_called()

    def test_provider_launch_failure_never_retries_or_falls_back_to_root(self):
        with patch.object(ci.subprocess, "Popen") as launch:
            child = launch.return_value.__enter__.return_value
            child.stdin.write.side_effect = BrokenPipeError()
            child.poll.return_value = 1
            with self.assertRaises(BrokenPipeError), ci.provider("guest", "bridge", Mock(), "release"):
                self.fail("Unexpected provider readiness")
            self.assertEqual(ci.STAGE, "provision-provider-launch")
            launch.assert_called_once()
            child.stdout.read1.assert_not_called()

    def test_provider_does_not_skip_a_non_json_line_before_valid_tickets(self):
        child = Mock()
        child.poll.return_value = None
        valid = json.dumps(dict(tickets=[c*43 for c in "abcd"], stop="z"*43)).encode() + b"\n"
        child.stdout.read1.side_effect = [b"private\n", valid]
        with patch.object(ci.select, "select", return_value=([7], [], [])), self.assertRaises(ValueError):
            ci.provider_ready(child)
        self.assertEqual(ci.STAGE, "provision-provider-non-json")
        child.stdout.read1.assert_called_once_with(512)

    def test_provider_startup_failures_never_advance_to_activation(self):
        tickets = [c * 43 for c in "abcd"]

        def reply(values, stop="z"*43):
            return json.dumps(dict(tickets=values, stop=stop)).encode() + b"\n"

        for line, stage in ((b"", "exit"), (b"OCI runtime exec failed: private\n", "launch"),
                            (b"private\n", "non-json"), (b"\xff\n", "non-json"),
                            (b"{}\n", "structure"), (b"x"*512, "framing"),
                            (b"{}\n{}\n", "framing"), (reply(tickets, None), "structure"),
                            (reply(tickets[:3]), "count"), (reply(tickets, "short"), "format"),
                            (reply(tickets, tickets[0]), "duplicate"), (reply(tickets[:2]*2), "duplicate"),
                            (b"{\"failed\":\"private\"}\n", "structure"),
                            (b"{\"failed\":\"secret\"}\n", "secret"),
                            (b"{\"failed\":\"listen\"}\n", "listen")):
            with (patch.object(ci.subprocess, "Popen") as launch,
                  patch.object(ci.select, "select", return_value=([7], [], []))):
                process = launch.return_value.__enter__.return_value
                process.stdout.read1.return_value = line
                process.poll.return_value = None
                with self.assertRaises(ValueError), ci.provider("guest", "bridge", Mock(), "release"):
                    self.fail("Unexpected provider readiness")
                self.assertEqual(ci.STAGE, "provision-provider-" + stage)
                process.kill.assert_called_once_with()

    def test_ready_requires_unique_fields_and_a_live_provider(self):
        process = Mock()
        process.poll.return_value = 1
        fields = json.dumps(dict(tickets=[c*43 for c in "abcd"], stop="z"*43)).encode()
        for line, stage in ((fields, "exit"), (b"{\"stop\":null," + fields[1:], "structure")):
            process.stdout.read1.return_value = line + b"\n"
            with patch.object(ci.select, "select", return_value=([7], [], [])), self.assertRaises(ValueError):
                ci.provider_ready(process)
            self.assertEqual(ci.STAGE, "provision-provider-" + stage)

    def test_provider_cannot_extend_deadline_with_partial_output(self):
        child = Mock()
        child.stdout.read1.return_value = b"{"
        with (patch.object(ci.time, "monotonic", side_effect=[0, 1, 2, 20]),
              patch.object(ci.select, "select", return_value=([7], [], [])),
              self.assertRaises(ValueError)):
            ci.provider_ready(child)
        self.assertEqual(ci.STAGE, "provision-provider-timeout")
        child.stdout.read1.assert_called_once_with(512)

    def test_two_distinct_owners_and_activation_before_second_pair(self):
        owner, other = "user_" + "a"*32, "user_" + "b"*32
        for linked, activated, stage in ((owner, True, "other-owner"), ("private", True, "other-owner"),
                                         (other, False, "activate"), (other, True, "inspect")):
            action = Mock(side_effect=[{"other": linked}, {"activated": activated}])
            inspect = Mock(side_effect=ValueError("private"))
            pair = Mock()
            with patch.object(ci, "provider") as start, self.assertRaises(ValueError):
                ci.dual_pair(action, owner, "guest", "bridge", Mock(), inspect, pair, "release")
            self.assertEqual(ci.STAGE, "provision-" + stage)
            self.assertEqual(start.call_count, int(linked == other))
            pair.assert_not_called()
        action = Mock(side_effect=[{"other": other}, {"activated": True}])
        with patch.object(ci, "provider") as start:
            tickets = start.return_value.__enter__.return_value
            ci.dual_pair(action, owner, "guest", "bridge", Mock(), Mock(return_value="base"), pair, "release")
        self.assertEqual([call.args for call in action.call_args_list], [("dual",), ("activate",)])
        pair.assert_called_once_with("base", tickets, other)


class ClientTest(unittest.TestCase):
    def test_rollback_revokes_both_owners_on_the_restored_listener(self):
        primary, other, restored = Mock(), Mock(), Mock()
        action = Mock(return_value=dict(grants=0, sessions=2, otherSessions=1))
        with ci.credentials(action, other, primary, "wrong-owner", restored):
            pass
        for session in (primary, other):
            session.verify_session_revoked.assert_called_once_with(restored)
        action.return_value["otherSessions"] = 0
        with self.assertRaises(ValueError), ci.credentials(action, other, primary, "wrong-owner", restored):
            pass

    def test_oidc_start_and_callback_keep_separate_private_sessions(self):
        from urllib.parse import urlencode
        issuer = Mock(origin=ci.ISSUER)
        state = "s"*43
        redirect = ci.AFTER + "/auth/oidc/callback"
        query = urlencode(dict(client_id="hostname-review", state=state, code_challenge_method="S256", redirect_uri=redirect))
        request = Message()
        request.add_header("Location", ci.ISSUER + "/authorize?" + query)
        cookie = "__Host-latex_renderer_oidc_state_" + state + "=" + state
        request.add_header("Set-Cookie", cookie + "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=300")
        response = Message()
        response.add_header("Location", "/app/")
        response.add_header("Set-Cookie", "__Host-latex_renderer_session="+"p"*43+"; Secure; Path=/; SameSite=Lax; HttpOnly")
        response.add_header("Set-Cookie", "__Host-latex_renderer_csrf="+"t"*43+"; Secure; Path=/; SameSite=Strict")
        for origin in (ci.BEFORE, ci.AFTER):
            client = Mock(origin=ci.AFTER, dual=True, cookie=None)
            client.request.side_effect = [(request, b""), (response, b"")]
            approval = Message()
            approval.add_header("Location", origin + "/auth/oidc/callback?code=once&state=" + state)
            issuer.request.return_value = approval, b""
            if origin == ci.BEFORE:
                with self.assertRaises(ValueError):
                    wire.Client.sign_in_oidc(client, issuer, "one-use", "owner")
                self.assertEqual(client.request.call_count, 1)
            else:
                wire.Client.sign_in_oidc(client, issuer, "one-use", "owner")
                self.assertEqual(client.request.call_args.kwargs["headers"], {"Cookie": cookie})
                client.read_owner.assert_called_once_with("owner")
                self.assertNotIn(state, client.cookie)

    def test_cleanup_after_lost_exchange_and_failed_revocation(self):
        client = Mock()
        action = Mock(return_value=dict(grants=1, sessions=1))
        with self.assertRaises(TimeoutError), ci.credentials(action, client):
            raise TimeoutError()
        action.assert_called_once_with("revoke")
        for counts in (dict(grants=1, sessions=1), dict(grants=2, sessions=0)):
            action.return_value = counts
            with self.assertRaises(ValueError), ci.credentials(action, client):
                pass
        client.verify_revoked.assert_not_called()
        action.return_value = dict(grants=2, sessions=1)
        client.verify_revoked.side_effect = ValueError()
        with self.assertRaises(ValueError), ci.credentials(action, client):
            pass
        client.verify_revoked.assert_called_once_with()

    def test_consent_and_pkce_exchange_reject_unrequested_scope(self):
        client = Mock(origin=ci.AFTER, cookie="private", tokens=[])
        consent, redirect = Message(), Message()
        csrf = "c"*32
        consent.add_header("Content-Type", "text/html")
        consent.add_header("Set-Cookie", f"oauth_csrf_{csrf}={csrf}; Secure")
        redirect.add_header("Location", "http://127.0.0.1:49152/callback?code=once&state=expected")
        client.request.side_effect = [(consent, b'method="post" action="/oauth/authorize"' + csrf.encode()),
                                      (redirect, b"")]
        client.json.side_effect = [
            dict(client_id="mcp_client_" + "c"*32, redirect_uris=["http://127.0.0.1:49152/callback"],
                 token_endpoint_auth_method="none"),
            dict(token_type="Bearer", scope="mcp:read mcp:render", expires_in=600,
                 access_token="mcp_at_" + "a"*43, refresh_token="mcp_rt_" + "b"*43),
        ]
        with (patch.object(wire.secrets, "token_urlsafe", side_effect=["v"*64, "expected"]),
              self.assertRaises(ValueError)):
            wire.Client.grant(client, "mcp:read")
        self.assertEqual(client.tokens, [])
        self.assertEqual(client.json.call_args.kwargs["form"]["code_verifier"], "v"*64)
        self.assertEqual(client.request.call_args.kwargs["form"]["resource"], ci.AFTER + "/mcp")

    def test_callback_bound_to_state_and_exact_redirect(self):
        address = "http://127.0.0.1:49152/callback"
        valid = address + "?code=once&state=expected"
        self.assertEqual(wire.callback(valid, address, "expected"), "once")
        for bad in (valid.replace("49152", "49153"), valid.replace("expected", "old"),
                    valid + "&code=other", valid + "#fragment", valid + "&error=denied"):
            with self.assertRaises(ValueError):
                wire.callback(bad, address, "expected")

    def test_password_and_me_must_identify_the_same_owner(self):
        headers = Message()
        csrf = "x"*43
        headers.add_header("Set-Cookie", "__Host-latex_renderer_session=" + "s"*43 +
                           "; HttpOnly; Secure; SameSite=Lax; Path=/")
        headers.add_header("Set-Cookie", "__Host-latex_renderer_csrf=" + csrf + "; Secure; SameSite=Strict; Path=/")
        result = dict(authenticated=True, authMode="password", csrfToken=csrf,
                      user=dict(role="owner", id="one", status="active"))
        for role, user in (("owner", "one"), ("owner", "other"), ("admin", "one")):
            client = Mock(origin=ci.AFTER)
            client.read_owner.side_effect = lambda expected: wire.Client.read_owner(client, expected)
            client.request.return_value = headers, json.dumps(result)
            client.json.return_value = dict(role=role, userId=user)
            if role == "owner" and user == "one":
                wire.Client.sign_in(client, "one", "fixture")
                client.json.assert_called_once_with(ci.ME, headers={"Cookie": client.cookie})
            else:
                with self.assertRaises(ValueError):
                    wire.Client.sign_in(client, "one", "fixture")

    def test_only_exact_permission_denial_for_the_same_call(self):
        result = dict(isError=True, structuredContent=dict(operation="create_render", success=False,
                                                          error=dict(code="INSUFFICIENT_SCOPE", status=403)))
        mcp = Mock()
        mcp.rpc.return_value = result
        wire.MCP.call(mcp, "create_render", {}, denied=True)
        for key, value in (("operation", "tools/list"), ("success", True), ("result", {}),
                           ("error", dict(code="INVALID_TOKEN", status=401)),
                           ("error", dict(code="FORBIDDEN", status=403))):
            mcp.rpc.return_value = dict(result, structuredContent=dict(result["structuredContent"], **{key: value}))
            with self.assertRaises(ValueError):
                wire.MCP.call(mcp, "create_render", {}, denied=True)
        record = json.dumps(dict(id="one", jsonrpc="2.0", result=result)).encode()
        self.assertEqual(wire.response_result("text/event-stream", b"data: " + record, "one"), result)
        with self.assertRaises(ValueError):
            wire.response_result("application/json", record, "two")
        with self.assertRaises(ValueError):
            wire.response_result("text/event-stream", (b"data: " + record + b"\n")*2, "one")

    def test_verified_bytes_and_text_belong_to_exact_job(self):
        raw = b"%PDF-contract"
        uri = "latex-renderer://jobs/job_one/output.pdf"
        item = dict(type="pdf", relativePath="result.pdf", mimeType="application/pdf",
                    size=len(raw), sha256=wire.digest(raw), resourceUri=uri)
        job = dict(id="job_one", artifacts=[item])
        content = dict(uri=uri, mimeType="application/pdf", blob=base64.b64encode(raw).decode())
        with patch.object(wire.subprocess, "run") as extract:
            extract.return_value.stdout = b"nonce\n\f"
            self.assertEqual(wire.check_pdf(job, content, "nonce"), item["sha256"])
            self.assertEqual(extract.call_args.kwargs["input"], raw)
            for bad in (dict(content, uri=uri+"2"), dict(content, blob=base64.b64encode(raw + b"x").decode())):
                with self.assertRaises(ValueError):
                    wire.check_pdf(job, bad, "nonce")
            with self.assertRaises(ValueError):
                wire.check_pdf(dict(job, id="job_two"), content, "nonce")
            with self.assertRaises(ValueError):
                wire.check_pdf(job, content, "other")

    def test_stale_job_or_wrong_origin_cannot_reach_resource(self):
        client = Mock(origin=ci.AFTER)
        job_id = "job_" + "1"*32
        job = dict(id=job_id, status="succeeded", retryOf=None, createdAt="2030-01-01T00:00:00.000Z",
                   webResultUrl=ci.AFTER + "/app/jobs/" + job_id + "/")
        for diff in (dict(createdAt="2020-01-01T00:00:00Z"), dict(webResultUrl=ci.BEFORE),
                     dict(retryOf="old"), dict(status="failed")):
            limited, allowed = Mock(), Mock()
            allowed.call.return_value = dict(job, **diff)
            with (patch.object(wire, "MCP", side_effect=[limited, allowed]),
                  patch.object(wire.time, "time_ns", return_value=1893456000000000000),
                  self.assertRaises(ValueError)):
                wire.render(client, "1")
            limited.call.assert_called_once_with("create_render", allowed.call.call_args.args[1], denied=True)
            limited.rpc.assert_not_called()

    def test_revocation_requires_invalid_bearers_and_retired_session(self):
        client = Mock(tokens=["one", "two"], cookie="fixture")
        client.verify_session_revoked.side_effect = lambda active: wire.Client.verify_session_revoked(client, active)
        invalid = {"error": "invalid_token"}
        for replies in ([invalid, {}], [invalid, invalid, {"error": {"code": "OTHER"}}]):
            client.json.side_effect = replies
            with self.assertRaises((ValueError, KeyError)):
                wire.Client.verify_revoked(client)


class EvidenceTest(unittest.TestCase):
    def setUp(self):
        common = dict(commit="a"*40, digest="sha256:" + "b"*64, mode="compact", architecture="amd64",
                      slot="c"*64, boot="d"*32)
        setup = dict(common, baseline=dict(tag="v1.7.4"), policy="complete")
        host = dict(common, tag="v9.2.0-rc.1", run="8/2", image="debian", package="e"*64, scope="lan",
                    leaf="f"*64, policy="0"*64, methods=["password"], admin=200, confirmationMs=41, authorized="create_render",
                    denied="INSUFFICIENT_SCOPE", revoked=True, callback=None)
        self.rows = [
            dict(setup, phase="paused", policy="fenced", boot="1"*32, slot="2"*64, passiveInstall=True, lockBusy=True),
            dict(setup, phase="ready", notify=True, restoredUnits=True),
            dict(setup, phase="applied", render=True, data=True),
            dict(host, phase="hostname-change", origin=ci.AFTER, generation="1"*64, configuration="2"*64,
                 job="job_" + "3"*32, source="4"*64, output="5"*64),
            dict(host, phase="hostname-return", origin=ci.BEFORE, generation="6"*64, configuration="7"*64,
                 job="job_" + "8"*32, source="9"*64, output="a"*64),
        ]
        dual = dict(host, methods=["password", "oidc"], policy="b"*64, callback=ci.AFTER + "/auth/oidc/callback")
        refusal = {k: v for k, v in dual.items() if k not in ("confirmationMs", "authorized", "denied")}
        self.rows.extend([
            dict(refusal, phase="dual-wrong-owner", origin=ci.BEFORE, generation="2"*64, configuration="3"*64, rolledBack=True),
            dict(refusal, phase="dual-expired", origin=ci.BEFORE, generation="3"*64, configuration="3"*64, rolledBack=True),
            dict(dual, phase="dual-change", origin=ci.AFTER, generation="4"*64, configuration="4"*64,
                 job="job_" + "4"*32, source="c"*64, output="b"*64),
            dict(dual, phase="dual-return", origin=ci.BEFORE, generation="5"*64, configuration="5"*64,
                 job="job_" + "5"*32, source="d"*64, output="c"*64, callback=ci.BEFORE + "/auth/oidc/callback"),
        ])

    def accepted(self, rows, script="hostname-evidence.jq"):
        result = subprocess.run(["jq", "-se", "--arg", "sha", "a"*40, "--arg", "digest", "sha256:" + "b"*64,
                                 "--arg", "mode", "compact", "--arg", "arch", "amd64", "--arg", "baseline", "earliest",
                                 "--arg", "tag", "v9.2.0-rc.1", "--arg", "run", "8/2", "--arg", "image", "debian",
                                 "--arg", "package", "e"*64, "-f", ROOT / script],
                                input="\n".join(map(json.dumps, rows)), capture_output=True, text=True, timeout=5)
        self.assertIn(result.returncode, (0, 1), result.stderr)
        return result.returncode == 0

    def test_exact_bound_pair_only(self):
        self.assertTrue(self.accepted(self.rows))
        self.assertFalse(self.accepted(self.rows[:5]))
        for index, key, value in ((5, "revoked", False), (6, "rolledBack", False), (5, "origin", ci.AFTER),
                                  (6, "configuration", "0"*64), (8, "callback", self.rows[7]["callback"]),
                                  (7, "methods", ["oidc"]), (8, "job", self.rows[3]["job"]), (8, "output", self.rows[4]["output"])):
            rows = deepcopy(self.rows)
            rows[index][key] = value
            self.assertFalse(self.accepted(rows))
        for script in ("transition-evidence.jq", "ingress-evidence.jq"):
            self.assertFalse(self.accepted(self.rows, script))
        for invalid in (self.rows[:-1], self.rows[::-1], self.rows + [dict(phase="failed")]):
            self.assertFalse(self.accepted(invalid))
        for key in ("job", "source", "output", "origin", "configuration", "generation"):
            rows = deepcopy(self.rows)
            rows[4][key] = rows[3][key]
            with self.subTest(key=key):
                self.assertFalse(self.accepted(rows))
        for key, value in (("commit", "f"*40), ("package", "a"*64), ("policy", "b"*64), ("run", "8/1"),
                           ("leaf", "2"*64), ("digest", "sha256:"+"d"*64), ("methods", ["oidc"]),
                           ("authorized", "initialize"), ("denied", "401"), ("revoked", False),
                           ("admin", 304), ("confirmationMs", 300000), ("extra", "private")):
            rows = deepcopy(self.rows)
            rows[3][key] = value
            with self.subTest(key=key):
                self.assertFalse(self.accepted(rows))

    def test_cleanup_reports_only_guest_and_volume_removal_results(self):
        source = (ROOT / "container-restart.sh").read_text()
        cleanup = source[source.index("cleanup() {"):source.index("trap cleanup EXIT")]
        script = cleanup + """
            unset SECONDS
            SECONDS=0
            HOSTNAME_ACCEPTANCE=$5 RUNNER_TEMP=$1 name=private image=private stage=$6 mode=compact
            run_docker() {
                echo private >&2
                case "$2" in
                    rm) return "$fixture_guest_status" ;;
                    volume)
                        echo "$3 $1" >> "$RUNNER_TEMP/calls"
                        if [[ $3 == ls ]]; then
                            [[ $1 == 10s && $4 == --quiet && $5 == --filter && $6 == name=private- ]] || return 2
                            case "$verification" in
                                remaining) echo private-var ;;
                                failed) return 1 ;;
                            esac
                            return 0
                        fi
                        [[ $3 == rm && $4 == private-opt && $5 == private-etc && $6 == private-var ]] || exit 2
                        echo private
                        return "$fixture_volume_status" ;;
                    image) return 0 ;;
                esac
            }
            fixture_guest_status=$2 fixture_volume_status=$3 verification=$4
            if [[ $# == 7 ]]; then
                transition_failure() {
                    echo "failure $1" >> "$RUNNER_TEMP/calls"
                    SECONDS=$((SECONDS + 70))
                }
                trap cleanup EXIT
                exit "$7"
            fi
            cleanup
        """
        cases = [(guest, volumes, "") for guest, volumes in
                 ((0, 0), (1, 0), (0, 1), (1, 1), (0, 124), (1, 124), (0, 137), (124, 0))]
        cases += [(0, 0, "remaining"), (0, 0, "failed")]
        for (enabled, stage), (guest, volumes, verification) in product(
                [("true", "hostname"), ("false", "font-inspection")], cases):
            with self.subTest(stage=stage, guest=guest, volumes=volumes, check=verification), tempfile.TemporaryDirectory() as runner:
                result = subprocess.run(["bash", "-euc", script, "fixture", runner, str(guest), str(volumes),
                                         verification, enabled, stage],
                                        stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=5)
                self.assertEqual(Path(runner, "calls").read_text(), "rm 90s\n" + ("" if volumes else "ls 10s\n"))
                failed = bool(volumes or verification)
                self.assertEqual(result.returncode, int(bool(guest or failed)))
                self.assertEqual(result.stdout, "")
                diagnostic = "destroy-volume-timeout" if volumes == 124 else "destroy-volume-failed"
                expected = diagnostic + "\n" if failed else ""
                if stage == "font-inspection" and guest:
                    prefix = "destroy-guest-timeout" if guest == 124 else "destroy-guest-failed"
                    expected = prefix + "\n" + expected
                self.assertEqual(result.stderr, expected)
                record = Path(runner, "transition.jsonl")
                if guest or failed:
                    self.assertEqual(json.loads(record.read_text()), dict(phase="failed", stage="destroy",
                                                                         status=1, guest=not guest, volumes=not failed))
                else:
                    self.assertFalse(record.exists())

        for enabled, stage, calls in (("true", "evidence", "rm 90s\nls 10s\n"),
                                      ("true", "apply", "rm 30s\n"),
                                      ("false", "hostname", "rm 30s\n"),
                                      ("false", "evidence", "rm 30s\n"),
                                      ("false", "font-inspection", "rm 35s\nls 10s\n")):
            with self.subTest(enabled=enabled, stage=stage), tempfile.TemporaryDirectory() as runner:
                result = subprocess.run(["bash", "-euc", script, "fixture", runner, "0", "0", "", enabled, stage, "75"],
                                        stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=5)
                self.assertEqual(result.returncode, 75)
                self.assertEqual(result.stdout + result.stderr, "")
                self.assertEqual(Path(runner, "calls").read_text(), "failure 75\n" + calls)

    def test_runner_relay_requires_branch_opt_in_and_propagates_client_failure(self):
        with tempfile.TemporaryDirectory() as runner:
            repo = Path(runner, "transition-repo")
            repo.mkdir()
            (repo / "fixture.deb").touch()
            script = """
                name=fixture mode=compact label=debian CI_ARCHITECTURE=amd64 RUNNER_TEMP=$1
                RELEASE_TAG=v1 SOURCE_COMMIT=fake fixture_dir=. INGRESS_REHEARSAL=$2
                GITHUB_WORKFLOW_REF=$3 GITHUB_REF=refs/heads/review GITHUB_RUN_ID=1 GITHUB_RUN_ATTEMPT=1
                HOSTNAME_ACCEPTANCE=true failure=$4
                wait_for_boot() { echo boot; }
                guest() { if [[ $1 == dpkg ]]; then echo amd64; fi; }
                restart_host() { echo restart; }
                copy_evidence() { :; }
                run_docker() { if [[ $* == *--workdir* ]]; then echo "$stage $*"; fi; }
                timeout() { echo "$*" >&2; return "$failure"; }
                jq() { echo "$*"; }
                source "$5/transition-container.sh"
            """
            for ingress, workflow, failure in (("true", BRANCH, "0"), ("true", BRANCH, "1"),
                                               ("false", BRANCH, "0"), ("true", "release", "0")):
                result = subprocess.run(["bash", "-euc", script, "fixture", runner, ingress, workflow, failure, ROOT],
                                        stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=5)
                enabled = workflow == BRANCH and ingress == "true"
                self.assertEqual(result.returncode, 0 if enabled and failure == "0" else 1, result.stderr)
                self.assertEqual("hostname_acceptance.py" in result.stderr, enabled)
                self.assertEqual("hostname-evidence.jq" in result.stdout, result.returncode == 0)
                if enabled:
                    self.assertIn("HOSTNAME_ACCEPTANCE=true", result.stdout)
                    self.assertNotIn("recovered", result.stdout)
                    self.assertEqual(result.stdout.count("restart\n"), 1)
