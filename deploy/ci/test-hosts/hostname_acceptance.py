"""Hosted runner driver. The guest is a separate network namespace and PID 1."""
from contextlib import contextmanager
from datetime import datetime
import errno
import ipaddress
import json
import os
from pathlib import Path
import re
import select
import signal
import ssl
import subprocess
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from hostname_client import AFTER, BEFORE, ISSUER, ME, Client, digest, render, require

DOCKER = "/usr/bin/docker"
FIXTURE = "/home/runner/work/transition/deploy/ci/test-hosts/hostname-fixture.mjs"
ENV = {"PATH": "/usr/bin:/bin", "LANG": "C.UTF-8", "TERM": "dumb"}
STAGE = "guard"
CLI_FAILURES = {
    "RETURN_TERMINAL_REQUIRED": "terminal-required",
    "INVALID_INPUT": "invalid-input",
    "PERMISSION_DENIED": "permission-denied",
    "HOSTNAME_METHODS_UNPROVEN": "methods-unproven",
    "OPERATION_FAILED": "operation-failed",
    "RECOVERY_REQUIRED": "recovery-required",
    "MUTATION_LOCK_BUSY": "lock-busy",
}


def terminal_failure(detail):
    global STAGE
    STAGE += "-" + detail
    raise ValueError("Hostname terminal failed")


def prompt_line(tty):
    # Only inspect unexpected CLI errors where a prompt is mandatory.
    # The expected rollback response has its own deadline and schema checks.
    line = tty.line()
    if line.startswith("{"):
        try:
            result = json.loads(line)
        except ValueError:
            terminal_failure("unexpected-output")
        if (type(result) is dict and type(result.get("format")) is int and result["format"] == 1
                and result.get("ok") is False and type(result.get("error")) is dict):
            code = result["error"].get("code")
            if type(code) is str:
                terminal_failure(CLI_FAILURES.get(code, "unknown-error"))
        terminal_failure("unexpected-output")
    return line


class Terminal:
    def __init__(self, fd):
        self.fd = fd
        self.pending = b""
        self.deadline = time.monotonic() + 300

    def line(self):
        while b"\n" not in self.pending:
            remaining = self.deadline - time.monotonic()
            if remaining <= 0 or not select.select([self.fd], [], [], remaining)[0]:
                terminal_failure("timeout")
            try:
                chunk = os.read(self.fd, 4096)
            except OSError as error:
                terminal_failure("eof" if error.errno == errno.EIO else "read-failed")
            if not chunk:
                terminal_failure("eof")
            require(len(self.pending) + len(chunk) <= 8192)
            self.pending += chunk
        line, self.pending = self.pending.split(b"\n", 1)
        return line.rstrip(b"\r").decode("ascii")

    def answer(self, phrase):
        if self.pending:
            terminal_failure("extra-output")
        if time.monotonic() >= self.deadline:
            terminal_failure("timeout")
        data = phrase.encode("ascii") + b"\r"
        try:
            written = os.write(self.fd, data)
        except OSError:
            terminal_failure("write-failed")
        if written != len(data):
            terminal_failure("short-write")

    def finished(self):
        require(not self.pending)
        try:
            require(not os.read(self.fd, 1))
        except OSError as error:
            if error.errno != errno.EIO:
                raise


@contextmanager
def terminal(name, operation, refusal):
    global STAGE
    # Docker allocates a controlling terminal in the guest. Give its client
    # a private PTY too, so no prompt or answer reaches workflow stdio.
    require(operation in ("change", "return"))
    STAGE += "-terminal"
    master, slave = os.openpty()
    try:
        with subprocess.Popen([DOCKER, "exec", "-it", "--user", "0", name, "/usr/bin/env", "-i",
                               "LANG=en_US.UTF-8", "PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
                               "/usr/bin/n624-latex", "server", "config", "hostname", operation],
                              stdin=slave, stdout=slave, stderr=slave, env=ENV) as process:
            os.close(slave)
            slave = None
            try:
                tty = Terminal(master)
                yield tty
                STAGE += "-exit"
                try:
                    status = process.wait(timeout=30)
                except subprocess.TimeoutExpired:
                    terminal_failure("timeout")
                if status != (4 if refusal else 0):
                    terminal_failure("signal" if status < 0 else "unexpected-status")
                tty.finished()
            finally:
                if process.poll() is None:
                    process.kill()
    finally:
        if slave is not None:
            os.close(slave)
        os.close(master)


def case_phase(dual, case):
    require(case in ("change", "return", "wrong-owner", "expired"))
    return ("dual-" if dual else "hostname-") + case


ROUTE_STAGES = {
    "routes-" + name for name in (
        "generate", "nginx", "management", "auth", "certificate", "open", "phase", "unit", "profile", "chain", "window",
        "origin", "input", "worker", "version", "review", "lock", "pin", "journal-read", "journal-match",
        "snapshot-read", "snapshot-match", "relock", "stability", "challenge", "template", "result", "deadline", "cancelled",
    )
} | {
    "routes-" + sample + "-" + step
    for sample in ("sample", "resample")
    for step in ("members", "master", "listener", "binary", "files", "stable")
} | {
    "routes-" + probe + "-" + step
    for probe in ("health", "gateway", "host", "relay")
    for step in ("interface", "connect", "socket", "tls", "request", "generation", "response",
                 "leaf-read", "leaf-match", "authorized", "peer-read", "peer-match", "send", "end-error",
                 "abort", "call-error", "upgrade", "body-error", "body-aborted", "oversize", "incomplete", "trailers")
}


@contextmanager
def diagnose_plan(action, phase):
    global STAGE
    try:
        yield
    except ValueError:
        if STAGE == phase + "-activation-operation-failed":
            detail = "unavailable"
            try:
                result = action("activation-stage")
                if type(result) is str and result in ROUTE_STAGES:
                    detail = result
                elif result in ("approval", "record", "compatibility", "readers", "snapshot", "binding", "pending",
                              "pause", "stop", "quiesced", "owner", "destination", "replace", "published",
                              "services", "start", "active", "health", "installed", "routes", "config", "admin",
                              "legacy-admin", "mcp", "rendering", "attest", "addresses", "reader", "listen",
                              "probe", "armed", "ready"):
                    detail = result
            except (ValueError, OSError, subprocess.SubprocessError):
                pass
            STAGE += "-" + detail
        if STAGE == phase + "-plan-operation-failed":
            detail = "unavailable"
            try:
                result = action("diagnose-plan")
                if (type(result) is dict and result.keys() == {"stage"} and
                        result["stage"] in ("lock", "release", "pin", "accounts", "selection", "snapshot",
                                            "update-settings", "environment", "review", "database", "runtime", "recovery",
                                            "sockets", "key-directories", "tls", "https", "reader-state", "reader-jobs",
                                            "reader-preflight", "reader-controller", "reader-operation", "reader-manifest",
                                            "reader-receipts",
                                            "reader-publication", "reader-build", "reader-prerequisites", "reader-protocol",
                                            "reader-dispatch", "reader-selection", "reader-slot", "reader-switch",
                                            "reader-bootstrap", "reader-helper", "reader-rollback", "reader-fallback",
                                            "reader-markers", "reader-policy", "reader-unit", "reader-dropins", "reader-boot",
                                            "reader-settled", "reader-stability", "owner", "worker", "reader-recheck",
                                            "not-reproduced")):
                    detail = result["stage"]
            except (ValueError, OSError, subprocess.SubprocessError):
                pass
            STAGE += "-" + detail
        raise


def decide(tty, operation, sign_in, seen, dual=False, refusal=None):
    global STAGE
    require(refusal is None or (dual and operation == "change" and refusal in ("wrong-owner", "expired")))
    target, current = (AFTER, BEFORE) if operation == "change" else (BEFORE, AFTER)
    plan = f"Switch from {current} to {target}. Check DNS, the certificate and any OIDC callbacks for both names."

    def expect(text):
        require(prompt_line(tty) == text)

    def approve(verb, answer=True):
        prefix = f"To approve, type {verb} {target} "
        match = re.fullmatch(re.escape(prefix) + "([a-f0-9]{12})", prompt_line(tty))
        require(match and match[1] not in seen)
        seen.add(match[1])
        if answer:
            tty.answer(f"{verb} {target} {match[1]}")

    phase = case_phase(dual, refusal or operation)
    if operation == "change":
        STAGE = phase + "-input"
        expect("Enter the new HTTPS origin including any nondefault port. Input is hidden.")
        STAGE = phase + "-input-answer"
        tty.answer(target)
    STAGE = phase + "-plan"
    expect(plan)
    STAGE = phase + "-plan-scope"
    expect("Network exposure  lan")
    STAGE = phase + "-plan-generation"
    generation = re.fullmatch(r"The operation ID is ([a-f0-9]{48})\.", prompt_line(tty))
    require(generation and generation[1] not in seen)
    seen.add(generation[1])
    if operation == "return":
        STAGE = phase + "-plan-previous"
        expect(f"Saved origin {target} will be replaced or removed.")
    STAGE = phase + "-plan-warning"
    expect("Apply stops the fixed service set, validates existing credentials/owner and recovers failures. "
           "No credentials are collected here.")
    STAGE = phase + "-approval"
    started = time.monotonic_ns()
    approve(operation.upper())
    STAGE = phase + "-activation"
    armed = prompt_line(tty)
    match = re.fullmatch(r"By (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z), open " + re.escape(target) +
                         r" from the intended network\. Sign in as the same owner with each method in separate "
                         r"private sessions\. Then open the GET address\.", armed)
    require(match)
    expires = datetime.fromisoformat(match[1]).timestamp()
    remaining = expires - time.time()
    require(0 < remaining <= 300)
    tty.deadline = min(tty.deadline, time.monotonic() + remaining)
    expect("Password  " + target + "/login/")
    if dual:
        expect("OIDC  " + target + "/auth/oidc/start")
    expect("GET " + target + ME)
    STAGE = phase + "-owner"
    sign_in()
    STAGE = phase + "-confirmation"
    def rollback():
        # Only observation of a failed command may outlive the decision.
        # Never send a terminal answer after the deadline.
        tty.deadline = time.monotonic() + max(0, expires - time.time()) + 180
        result = json.loads(tty.line())
        require(time.time() >= expires and result["format"] == 1 and result["ok"] is False and
                result["error"]["code"] == "OPERATION_FAILED")
        return generation[1], None

    if refusal == "wrong-owner":
        return rollback()  # Even a confirmation prompt must fail this case.
    expect(plan)
    expect("Network exposure  lan")
    expect(generation[0])
    methods = "password, oidc" if dual else "password"
    expect("Sign-in and owner  " + methods + "  GET " + target + ME + "  200")
    require(time.time() < expires)
    if refusal == "expired":
        approve("COMMIT", answer=False)
        return rollback()
    approve("COMMIT")
    elapsed = (time.monotonic_ns() - started) // 1_000_000
    require(0 <= elapsed < 300_000 and time.time() < expires)
    expect("Changes applied. Sign in and test a render.")
    status = "changed" if operation == "change" else "returned"
    require(json.loads(tty.line()) == dict(format=1, ok=True, status=status))
    return generation[1], elapsed


def docker(*args):
    return subprocess.run([DOCKER, *args], check=True, env=ENV, stdin=subprocess.DEVNULL,
                          capture_output=True, timeout=100).stdout.decode().strip()


def guard(env, name):
    require(env["RUNNER_ENVIRONMENT"] == "github-hosted" and env["GITHUB_ACTIONS"] == "true" and
            env["INGRESS_REHEARSAL"] == env["HOSTNAME_ACCEPTANCE"] == "true" and
            env["GITHUB_REF"].startswith("refs/heads/") and
            env["GITHUB_WORKFLOW_REF"].endswith("/server-update-validation.yml@" + env["GITHUB_REF"]) and
            re.fullmatch(r"stage0-host-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", name) and
            re.fullmatch(r"[1-9]\d*", env["GITHUB_RUN_ID"]) and
            re.fullmatch(r"[1-9]\d*", env["GITHUB_RUN_ATTEMPT"]))


@contextmanager
def credentials(action, client, password_session=None, refusal=None, restored=None):
    # Revoke from the guest even if the terminal, exchange or transport
    # failed before the client learned which credentials were issued.
    try:
        yield
    finally:
        revoked = action("revoke")
    require(revoked["grants"] == (0 if refusal else 2) and revoked["sessions"] >= (2 if password_session else 1))
    if password_session:
        require(revoked["otherSessions"] == (1 if refusal == "wrong-owner" else 0))
        # Test both retired sessions against the active Admin endpoint on
        # this same pinned installation, including after failed activation.
        for session in (client, password_session):
            session.verify_session_revoked(restored or client)
    if not refusal:
        client.verify_revoked()


def provision_action(action, command):
    global STAGE
    labels = {
        "dual": ("dual-inspect", "dual-lock", "dual-environment", "dual-preflight", "dual-secret",
                 "dual-link", "dual-link-identities", "dual-link-invitation", "dual-link-principal",
                 "dual-link-first-owner", "dual-link-second-owner", "dual-link-commit", "dual-publish", "dual-unlock"),
        "activate": ("activate-inspect", "activate-selection", "activate-restart"),
    }[command]
    STAGE = "provision-" + command
    try:
        return action(command)
    except subprocess.CalledProcessError as error:
        # Compare complete fixed responses. Never report child output.
        for label in labels:
            if error.stdout == json.dumps({"failed": label}, separators=(",", ":")).encode():
                STAGE = "provision-" + label
        raise


def provider_ready(process):
    global STAGE
    # One bounded line on the private pipe. Never log or skip a preamble.
    deadline = time.monotonic() + 20
    line = b""
    while b"\n" not in line:
        STAGE = "provision-provider-timeout"
        remaining = deadline - time.monotonic()
        require(remaining > 0 and select.select([process.stdout], [], [], remaining)[0])
        STAGE = "provision-provider-exit"
        chunk = process.stdout.read1(512 - len(line))
        require(chunk)
        STAGE = "provision-provider-timeout"
        require(time.monotonic() < deadline)
        line += chunk
        STAGE = "provision-provider-launch"
        require(not line.startswith(b"OCI runtime exec failed:"))
        STAGE = "provision-provider-framing"
        require(len(line) < 512 and b"\n" not in line[:-1])

    def unique_fields(pairs):
        fields = dict(pairs)
        return fields if len(fields) == len(pairs) else None

    STAGE = "provision-provider-non-json"
    try:
        ready = json.loads(line.decode("utf-8"), object_pairs_hook=unique_fields)
    except ValueError:
        if process.poll() is not None:
            STAGE = "provision-provider-exit"
        raise ValueError("Invalid provider response") from None
    STAGE = "provision-provider-structure"
    for label in ("guest", "marker", "secret", "signing", "tls", "listen"):
        if ready == {"failed": label}:
            STAGE = "provision-provider-" + label
            require(False)
    require(type(ready) is dict and ready.keys() == {"tickets", "stop"})
    tickets, stop = ready["tickets"], ready["stop"]
    require(type(tickets) is list and all(type(value) is str for value in [*tickets, stop]))
    STAGE = "provision-provider-count"
    require(len(tickets) == 4)
    STAGE = "provision-provider-format"
    require(all(re.fullmatch(r"[a-zA-Z0-9_-]{43}", value) for value in [*tickets, stop]))
    STAGE = "provision-provider-duplicate"
    require(len(set([*tickets, stop])) == 5)
    STAGE = "provision-provider-exit"
    require(process.poll() is None)
    return tickets, stop


@contextmanager
def provider(cid, bridge, issuer, release):
    global STAGE
    STAGE = "provision-provider-launch"
    source = Path(__file__).with_name("hostname-provider.mjs").read_bytes()
    # The installer creates the account inside the running guest. As in
    # databaseAction, let runuser resolve it and drop privileges before Node
    # reads stdin. The provider checks the pinned cwd against current.
    args = [DOCKER, "exec", "-i", "--user", "0", "--workdir", release, cid,
            "/usr/sbin/runuser", "-u", "latex-renderer", "--",
            "/usr/local/bin/node", "--input-type=module", "-", *bridge.split()]
    with subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                          env=ENV) as process:
        try:
            process.stdin.write(source)
            process.stdin.close()
            tickets, stop = provider_ready(process)
            try:
                yield iter(tickets)
                STAGE = "provision-provider-close"
            finally:
                issuer.request("/close", 204, data={}, headers={"Authorization": "Bearer " + stop})
                require(process.wait(timeout=10) == 0)
        finally:
            if process.poll() is None:
                process.kill()


def dual_pair(action, owner, cid, bridge, issuer, inspect, pair, release):
    global STAGE
    linked = provision_action(action, "dual")
    STAGE = "provision-other-owner"
    other = linked["other"]
    require(other != owner and re.fullmatch("user_[a-f0-9]{32}", other))
    with provider(cid, bridge, issuer, release) as tickets:
        require(provision_action(action, "activate") == {"activated": True})
        STAGE = "provision-inspect"
        base = inspect()
        STAGE = "provision-baseline"
        pair(base, tickets, other)


def run(name, package):
    global STAGE
    env = os.environ
    guard(env, name)
    require(os.geteuid() != 0 and sys.flags.isolated and sys.flags.no_site)
    require(re.fullmatch("[0-9a-f]{64}", package))
    cid = docker("inspect", "--format", "{{.Id}}", name)
    require(re.fullmatch("[0-9a-f]{64}", cid))
    network = json.loads(docker("inspect", "--format", "{{json .NetworkSettings.Networks}}", cid))
    require(list(network) == ["bridge"])
    bridge = network["bridge"]["IPAddress"] + " " + network["bridge"]["Gateway"]
    for value in bridge.split():
        ip = ipaddress.IPv4Address(value)
        require(ip.is_private and not ip.is_loopback and not ip.is_link_local)
    run_id = env["GITHUB_RUN_ID"]
    tag = env["RELEASE_TAG"]
    version = tag[1:]
    commit = env["SOURCE_COMMIT"]
    launcher = digest((Path(__file__).resolve().parents[2] / "apt/launcher.sh").read_bytes())

    def guest(*args):
        return docker("exec", cid, *args)

    def action(command):
        if command == "activation-stage":
            return guest("/usr/bin/head", "-c", "32", "/run/hostname-activation-stage")
        trust = ("-e", "NODE_USE_SYSTEM_CA=1") if command == "diagnose-plan" else ()
        return json.loads(docker("exec", "-e", "GITHUB_RUN_ID=" + run_id, *trust, cid,
                                 "/usr/local/bin/node", FIXTURE, command))

    def inspect():
        value = action("inspect")
        require(value["bridge"] == bridge and value["mode"] == env["TRANSITION_MODE"] and
                value["commit"] == commit and value["version"] == version and
                value["release"] == "/opt/latex-renderer/releases/" + tag + "-" + commit[:12] and
                guest("sha256sum", "/usr/bin/n624-latex").split()[0] == launcher and
                guest("dpkg-query", "-W", "-f=${db:Status-Status} ${Architecture} ${Version}", "n624-latex") ==
                "installed " + env["CI_ARCHITECTURE"] + " " + version.replace("-rc.", "~rc.") and
                guest("sh", "-ec", 'set -- /repo/*.deb; test "$#" = 1; sha256sum "$1"').split()[0] == package)
        return value

    STAGE = "installation"
    records = []
    try:
        initial = inspect()
        require(initial["origin"] == BEFORE and initial["prior"] is None)
        applied = json.loads(guest("tail", "-n", "1", "/var/lib/transition.jsonl"))
        require(applied["phase"] == "applied" and applied["commit"] == commit and
                re.fullmatch("sha256:[a-f0-9]{64}", applied["digest"]) and
                re.fullmatch("[a-f0-9]{64}", applied["slot"]) and applied["slot"] == initial["slot"] and
                re.fullmatch("[a-f0-9]{32}", applied["boot"]) and
                guest("systemctl", "show", "--property=InvocationID", "--value", "stage0-record.service") ==
                applied["boot"])
        leaf = initial["leaf"]
        pem = guest("cat", "/etc/latex-renderer/secrets/https-cert.pem")
        require(digest(ssl.PEM_cert_to_DER_cert(pem)) == leaf)
        password = guest("cat", "/etc/latex-renderer/ci/password")
        require(re.fullmatch(r"[a-zA-Z0-9_-]{43}", password))
        seen = set()
        issuer = Client(ISSUER, bridge, pem, leaf)
        owner = initial["ownerId"]

        def pair(base, tickets=None, other_owner=None):
            global STAGE
            dual = tickets is not None
            require(base["origin"] == BEFORE and base["prior"] is None and base["oidcEnabled"] is dual and
                    all(base[k] == initial[k] for k in ("leaf", "ownerId", "slot")))
            if dual:
                STAGE = "provision-origin"
            restored = Client(BEFORE, bridge, pem, leaf, dual)
            restored.check_origin()
            methods = ["password", "oidc"] if dual else ["password"]
            cases = ["wrong-owner", "expired"] if dual else []
            for case in cases + ["change", "return"]:
                phase = case_phase(dual, case)
                STAGE = phase
                refusal = case if case in cases else None
                operation = "return" if case == "return" else "change"
                target = BEFORE if operation == "return" else AFTER
                client = Client(target, bridge, pem, leaf, dual)
                password_session = Client(target, bridge, pem, leaf, dual) if dual else None

                def login():
                    (password_session or client).sign_in(owner, password)
                    if dual:
                        who = other_owner if case == "wrong-owner" else owner
                        client.sign_in_oidc(issuer, next(tickets), who)
                        require(client.cookie != password_session.cookie)
                        password_session.read_owner(owner)

                with credentials(action, client, password_session, refusal, restored if refusal else None):
                    with diagnose_plan(action, phase), terminal(cid, operation, refusal) as tty:
                        generation, elapsed = decide(tty, operation, login, seen, dual, refusal)
                    STAGE = phase + "-installed"
                    installed = inspect()
                    origin = BEFORE if refusal else target
                    require(installed["origin"] == origin and
                            all(installed[k] == base[k] for k in ("leaf", "ownerId", "policy", "slot", "oidcEnabled")))
                    inactive = BEFORE if origin == AFTER else AFTER
                    Client(inactive, bridge, pem, leaf, dual).request("/auth/config", 421)
                    if refusal:
                        require(installed == base and elapsed is None)
                        restored.check_origin()
                        result = dict(rolledBack=True)
                    else:
                        if operation == "change":
                            require(installed["prior"]["previousOrigin"] == BEFORE and
                                    installed["prior"]["generation"] == generation)
                        else:
                            require(installed["prior"] is None)
                        STAGE = phase + "-remote"
                        result = dict(confirmationMs=elapsed, authorized="create_render", denied="INSUFFICIENT_SCOPE",
                                      **render(client, version))
                    require(inspect() == installed)
                    STAGE = phase + "-revocation"
                records.append(dict(phase=phase, origin=origin, generation=digest(generation.encode()),
                                    commit=commit, tag=tag, digest=applied["digest"], package=package,
                                    boot=applied["boot"], slot=applied["slot"], image=env["HOST_LABEL"],
                                    mode=env["TRANSITION_MODE"], architecture=env["CI_ARCHITECTURE"],
                                    run=run_id + "/" + env["GITHUB_RUN_ATTEMPT"], leaf=leaf, policy=installed["policy"],
                                    configuration=installed["configuration"], scope="lan", methods=methods,
                                    callback=target + "/auth/oidc/callback" if dual else None,
                                    admin=200, revoked=True, **result))

        pair(initial)
        dual_pair(action, owner, cid, bridge, issuer, inspect, pair, initial["release"])
        STAGE = "round-trip-evidence"
        for field in ("job", "source", "output", "configuration"):
            require(len({record[field] for record in records if "job" in record}) == 4)
        STAGE = "retirement"
    finally:
        require(action("retire") == dict(grants=0, sessions=0, otherSessions=0))
    for record in records:
        print(json.dumps(record, separators=(",", ":")))


if __name__ == "__main__":
    def interrupted(*_):
        raise InterruptedError()
    signal.signal(signal.SIGTERM, interrupted)
    try:
        run(*sys.argv[1:])
    except BaseException:
        # Exceptions may contain terminal answers, cookies or HTTP bodies.
        print("Disposable hostname acceptance failed at " + STAGE, file=sys.stderr)
        sys.exit(1)
