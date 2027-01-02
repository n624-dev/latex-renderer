"""Durable installed-host preflight, loaded by the signed package guard."""
from contextlib import ExitStack
import base64
from datetime import datetime, timezone
import fcntl
import fnmatch
import grp
import hashlib
import http.client
import json
import os
from pathlib import Path
import pwd
import re
import shlex
import shutil
import signal
import socket
import struct
import stat
import subprocess
import tarfile
import tempfile
import time

APP = Path("/opt/latex-renderer")
POLICY = APP / "updater/host-mutation-v1"
RECORD = POLICY / "preflight.json"
SOURCE = Path("/usr/lib/n624-latex/server/deploy/scripts")
SYSTEM = Path("/etc/systemd/system")
LIB = Path("/usr/local/libexec")
MUTATION = Path("/run/latex-renderer-mutation/mutation.lock")
COMPAT = Path("/run/latex-renderer/mutation.lock")
HELPER = APP / "update-staging/update-helper.lock"
BACKUP_ENV = Path("/etc/latex-renderer/backup.env")
SOCKET = "/run/latex-renderer/update-manager.sock"
USER = "latex-renderer-update"
RETRY = "Retry sudo /usr/bin/n624-latex server update-preflight."
GUIDE = "https://latex-render.n624.jp/en/docs/updates/#update-preflight"
PREFIX = "latex-renderer-"
MANAGER = PREFIX + "update-manager.service"
LISTENER = PREFIX + "update-manager.socket"
IMAGE = PREFIX + "image-manager.service"
OUTPUT = PREFIX + "output.service"
TRANSPORT = (LISTENER, MANAGER)
RECOVERY = tuple(PREFIX + name + ".service" for name in (
    "updater-recovery", "authentication-recovery", "host-runtime-recovery",
))
SOCKETS = tuple(PREFIX + name + ".socket" for name in (
    "image-manager", "internal-api", "remote-mcp", "worker", "standalone-gateway", "output-quota",
))
TRIGGERS = tuple(PREFIX + name for name in (
    "update-refresh.timer", "update-recovery-gc.timer", "host-runtime-refresh.timer",
    "host-runtime-refresh.path", "image-refresh.timer", "image-operation-watchdog.timer",
    "engine-idle.timer", "backup.timer", "backup-control.socket", "worker-reconcile.timer",
)) + SOCKETS
WORK = tuple(PREFIX + name + ".service" for name in (
    "update-refresh", "updater-activate", "update-recovery-gc", "host-runtime-refresh",
    "image-refresh", "image-operation-watchdog", "engine-idle", "backup", "backup-verify",
    "authentication-recovery-finish", "worker-reconcile",
))
REPEATED = tuple(PREFIX + name + ".service" for name in (
    "backup", "image-refresh", "update-refresh", "image-operation-watchdog",
))
DEPENDENTS = tuple(PREFIX + name + ".service" for name in (
    "internal-api", "remote-mcp", "worker", "standalone-gateway", "public-mcp-agent",
))
INSTANCES = ("latex-renderer-output-quota@*.service", "latex-renderer-backup-control@*.service")
UNITS = TRIGGERS + WORK + TRANSPORT + (IMAGE, OUTPUT) + DEPENDENTS
# Publish the refresh and controller conditions first on the initial pass.
FENCED = WORK + TRANSPORT + TRIGGERS + (IMAGE, OUTPUT) + DEPENDENTS + RECOVERY
PHASES = ("started", "fenced", "quiesced", "installed", "notify", "complete")
FENCE = b"[Unit]\nConditionPathExists=/run/latex-renderer-preflight-paused/allow-start\n"
LIMIT = 1024 * 1024
# The Worker finishes its active render before it stops. Its unit allows 15 minutes.
DRAIN_SECONDS = 16 * 60
SETTLE_SECONDS = 30


class Busy(Exception):
    pass


class RegistrationError(ValueError):
    pass


class ActivationPending(Busy):
    """A released controller still needs to confirm its startup activation."""


class Unsettled(Busy):
    """A state that normally passes within seconds. The check that failed changed nothing."""


class RestoreMismatch(Busy):
    """Readiness passed, but systemd did not retain the requested configuration."""


def require(condition, message):
    if not condition:
        raise Busy(message)


def encode(value):
    return (json.dumps(value, sort_keys=True, separators=(",", ":")) + "\n").encode()


def digest(data):
    return hashlib.sha256(data).hexdigest()


def sync(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def reconcile(path, expected=None, mode=None):
    """Confirm the visible identity and sync both sides of a publication."""
    if expected is None:
        require(not os.path.lexists(path), f"Expected {path} to be absent.")
    else:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as source:
            info = os.fstat(fd)
            require(stat.S_ISREG(info.st_mode) and stat.S_IMODE(info.st_mode) == mode
                    and digest(source.read()) == expected, f"Check the published entry {path}.")
            os.fsync(fd)
            require(os.path.samestat(info, path.lstat()), "Published host identity changed.")
    sync(path.parent)


def remove(path):
    path.unlink(missing_ok=True)
    reconcile(path)


def atomic(path, data, mode):
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix=".preflight-", delete=False) as stage:
        try:
            stage.write(data)
            stage.flush()
            os.fchmod(stage.fileno(), mode)
            os.fsync(stage.fileno())
            os.replace(stage.name, path)
            reconcile(path, digest(data), mode)
        finally:
            Path(stage.name).unlink(missing_ok=True)


# The controller owns both the operation journal and state. Keep all access to
# those files under its service identity, including temporary file creation.
STATE_PROGRAM = r"""
import json, os, re, stat, sys
os.chdir('/var/lib/latex-renderer/update-manager')
def read(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as f:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_size > 1048576:
            raise ValueError('Expected bounded controller state')
        return json.loads(f.read(1048577))
s = read('state.json')
if s['version'] != 1 or s['policy']['channel'] != 'stable' or s['policy']['mode'] not in ('notify','automatic'):
    sys.exit(75)
op = s.get('lastOperationId')
error = s.get('lastError')
recover = sys.argv[1] == 'recover'
if (recover or sys.argv[1] == 'compare') and json.load(sys.stdin) != [op, error]:
    sys.exit(75)
if recover and (op is None or error is None):
    sys.exit(75)
if op is not None:
    if not re.fullmatch('updop_[A-Za-z0-9_-]+', op):
        sys.exit(75)
    try:
        entry = read('operations/' + op + '.json')
    except FileNotFoundError:
        if recover:
            raise
    else:
        # A release check can clear lastError while retaining this journal.
        if entry['id'] != op or not entry.get('finishedAt') or entry.get('interrupted'):
            sys.exit(75)
        if entry['status'] == 'failed':
            message = entry['error']
            if not isinstance(message, str) or not message:
                sys.exit(75)
            # These requests ended before the application changed. Earlier
            # controllers saved the target before some of these results, and
            # some messages point the owner to the recovery guide.
            unavailable = 'Application-only rollback is unavailable. Use the full recovery procedure.'
            helper = 'Privileged Update Manager helper exited with code 75: Application '
            # Releases through 1.8.0-rc.2 reported a failed pre-deployment backup
            # as a failed deployment. Its stack has no deployFromAssembly call.
            # They did the same when a check refused to begin the deployment.
            earlier = (
                r'Deployment failed(?: and this release declares its migration non-rollback-compatible)?\. ' +
                re.escape(unavailable) + r' Privileged Update Manager helper exited with code 1: .*\nError: ')
            backup = re.compile(
                earlier + r'(?:/usr/bin/)?systemctl exited with code (?:\d+|null)'
                r'\n +at runLogged \([^\n]+\)(?:\n +at process\.[^\n]+)?'
                r'\n +at async deploySealedAssembly \([^\n]+\)\n', re.S)
            check = re.compile(
                earlier + r'(?:Recovery waits for active backup/cleanup/export to finish|'
                r'RECOVERY_CAPACITY_BLOCKED: [^\n]+|'
                r'Application update requires normal maintenance mode [^\n]+)\n +at ', re.S)
            refused = (
                entry['type'] in ('apply', 'automatic-apply') and (
                    message.startswith(helper + 'update preparation failed: ') or
                    (backup.match(message) and 'deployFromAssembly' not in message) or
                    (check.match(message) and 'RECOVERY_REVIEW_REQUIRED' not in message))
            ) or (
                entry['type'] == 'rollback' and (
                    message.startswith(helper + 'rollback preparation failed: ') or
                    message == 'Rollback to v1.7.4 requires a supported, root-owned /usr/local/bin/gh regular executable.' or
                    entry['expectedUpdater'] is None and message in (
                        'The active release does not declare its schema rollback-compatible. Recover from the '
                        'verified pre-upgrade database and storage point (docs/update-recovery.md).',
                        'No previous known-good application release is available. ' + unavailable,
                        unavailable,
                    ))
            )
            if (entry['type'] not in ('apply', 'automatic-apply', 'rollback') or
                    (entry['expectedUpdater'] is not None and not refused) or error not in (None, message) or
                    (not recover and not refused and
                     re.search('recovery|operator review|unconfirmed|inspect the active release', message, re.I))):
                sys.exit(75)
            error = None
        elif entry['status'] != 'succeeded':
            sys.exit(75)
if error is not None:
    sys.exit(75)
if sys.argv[1] == 'notify':
    s['policy']['mode'] = 'notify'
    temp = '.preflight-state.tmp'
    try:
        os.unlink(temp)
    except FileNotFoundError:
        pass
    with os.fdopen(os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'wb') as f:
        f.write((json.dumps(s, indent=2)+'\n').encode())
        f.flush()
        os.fchmod(f.fileno(), 0o640)
        os.fsync(f.fileno())
    os.replace(temp, 'state.json')
if sys.argv[1] in ('notify', 'confirm'):
    if read('state.json')['policy']['mode'] != 'notify':
        sys.exit(75)
    for path, flags in [('state.json', os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), ('.', os.O_DIRECTORY)]:
        fd = os.open(path, flags)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
if sys.argv[1] == 'pending':
    receipt = json.load(sys.stdin)
    print(json.dumps(None if s['policy']['mode'] == 'automatic' else receipt is not None and
                     (s.get('policyPreflightId') != receipt or s.get('policyReason') == 'preflight')))
else:
    print(json.dumps(s['policy']))
"""


def check_response(response, notify):
    unavailable = f"Controller state is unavailable (HTTP {response.status})."
    if notify and response.status == 409:
        data = response.read(LIMIT + 1)
        try:
            if len(data) <= LIMIT and json.loads(data)["error"]["code"] == "UPDATE_ACTIVATION_PENDING":
                raise ActivationPending(unavailable)
        except (KeyError, TypeError, ValueError):
            pass
    require(response.status == 200, unavailable)


class Preflight:
    paused_services = False

    def __init__(self, runtime):
        self.rt = runtime
        self.package = json.loads(self.read(SOURCE / "preflight.json"))
        self.user = pwd.getpwnam(USER)
        self.gid = grp.getgrnam("latex-renderer").gr_gid
        require(self.user.pw_uid and self.user.pw_gid == self.gid and self.gid, "Check the Updater service account.")
        self.record = None
        version = POLICY / "policy-version"
        if version.exists():
            require(self.read(version) == b"1\n", "Use a compatible host policy package.")

    def read(self, path):
        with self.rt.open_sealed(str(path)) as (_, fd), os.fdopen(fd, "rb", closefd=False) as source:
            return source.read()

    def directory(self, path):
        with self.rt.open_sealed(str(path.parent), stat.S_ISDIR):
            path.mkdir(mode=0o755, exist_ok=True)
            sync(path.parent)
        with self.rt.open_sealed(str(path), stat.S_ISDIR):
            pass

    def run(self, *command, timeout=15, **options):
        return subprocess.run(command, env=self.rt.clean_environment(), cwd="/", timeout=timeout,
                              stdout=subprocess.PIPE, check=True, text=True, **options).stdout

    def ctl(self, *args, timeout=20):
        return self.run("/usr/bin/systemctl", *args, timeout=timeout)

    def check_backup_upload(self):
        # EnvironmentFile overrides Environment in the tagged backup unit.
        key = "BACKUP_UPLOAD_EXECUTABLE"
        settings = self.ctl("show", "--property=Environment", "--value", PREFIX + "backup.service")
        executable = next((item.split("=", 1)[1] for item in shlex.split(settings or "")
                           if item.startswith(key + "=")), "")
        try:
            contents = self.read(BACKUP_ENV).decode()
        except FileNotFoundError:
            contents = ""
        for line in contents.replace("\\\n", "").splitlines():
            name, sep, value = line.partition("=")
            if sep and name.strip() == key:
                executable = " ".join(shlex.split(value))
        if executable:
            path = Path(os.path.normpath(executable))
            local = Path("/usr/local/bin")
            if "/" not in executable and (local / executable).exists():
                path = local / executable
            require(not path.is_relative_to(local) and not path.resolve().is_relative_to(local),
                    "Set BACKUP_UPLOAD_EXECUTABLE to a trusted program outside /usr/local/bin before preflight.")

    def state(self, action="read", observed=None):
        try:
            return json.loads(self.run("/usr/bin/python3", "-I", "-B", "-S", "-c", STATE_PROGRAM, action,
                                       user=self.user.pw_uid, group=self.gid, extra_groups=[], timeout=5,
                                       input=json.dumps(observed)))
        except subprocess.CalledProcessError:
            raise Busy("Resolve the controller state or unfinished operation first.") from None

    def lock(self, stack, path):
        _, fd = stack.enter_context(self.rt.open_sealed(str(path)))
        info = os.fstat(fd)
        require(info.st_nlink == 1, "Check the host lock layout.")
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise Busy("Host operation in progress.") from None
        require(os.path.samestat(info, path.lstat()), "Host lock changed.")
        return info

    def admission(self, stack):
        info = self.lock(stack, MUTATION)
        parent, compat = MUTATION.parent.lstat(), COMPAT.parent.lstat()
        require(all(stat.S_ISDIR(entry.st_mode) and entry.st_uid == 0 and entry.st_gid == self.gid
                    and stat.S_IMODE(entry.st_mode) == mode for entry, mode in ((parent, 0o750), (compat, 0o1770)))
                and stat.S_IMODE(info.st_mode) == 0o440 and info.st_gid == self.gid
                and os.path.samestat(info, COMPAT.lstat()), "Restore the protected host mutation layout first.")
        self.rt.require_updater_journals_idle()
        # An unused helper may have no lock yet. Check busy hosts before creation.
        require(not (POLICY.parent / "host-policy-bootstrap.json").exists(), "Finish Updater bootstrap first.")
        require(not (POLICY.parent / "host-policy-installer.json").exists(),
                "Finish the interrupted host policy installation first.")
        self.record = self.load()
        self.idle()
        if self.record is None or self.record["phase"] == "complete":
            self.pending = self.snapshot()
        try:
            helper = os.fstat(self.rt.lock_helper(stack, str(HELPER), self.gid))
        except self.rt.GenerationBusy:
            raise Busy("Host operation in progress.") from None
        self.idle()
        return {"device": helper.st_dev, "inode": helper.st_ino, "cgroup": "idle"}

    def admit(self, stack):
        """Retry admission briefly for passing states. It releases the locks between
        attempts, so the queued jobs can finish, and changes no host configuration."""
        deadline = time.monotonic() + SETTLE_SECONDS
        while True:
            with ExitStack() as attempt:
                try:
                    helper = self.admission(attempt)
                    stack.enter_context(attempt.pop_all())
                    return helper
                except Unsettled:
                    if time.monotonic() >= deadline:
                        raise
            time.sleep(1)

    def load(self):
        try:
            raw = self.read(RECORD)
            record = json.loads(raw)
            reconcile(RECORD, digest(raw), 0o600)
        except FileNotFoundError:
            return None
        if record["phase"] == "complete" and (POLICY / "completing").exists():
            record["phase"] = "notify"
        self.check_package(record)
        return record

    def check_package(self, record):
        def version(value):
            match = re.fullmatch(r"(\d+)\.(\d+)\.(\d+)(?:-rc\.([1-9]\d*))?", value)
            require(match, "Check the recorded package version.")
            major, minor, patch, rc = match.groups()
            return int(major), int(minor), int(patch), rc is None, int(rc or 0)

        require(record["policyVersion"] == 1 and record["phase"] in PHASES,
                "Use a compatible host policy package.")
        if record["package"] != self.package["version"]:
            require(version(self.package["version"]) > version(record["package"]),
                    "Use the recorded signed preflight package or a newer compatible version.")

    def idle(self):
        require(not os.path.lexists("/var/lib/latex-renderer-image-manager/activation-journal.json"),
                "Complete Image Manager recovery first.")
        require(not os.path.lexists("/var/lib/latex-renderer-update-recovery/operation.json"),
                "Complete application recovery first.")
        for name in ("installation", "authentication"):
            require(not os.path.lexists(f"/etc/latex-renderer/{name}-transaction/journal.json"),
                    "Complete setup and authentication recovery first.")
        patterns = INSTANCES + ("latex-renderer-update-manager-restart-*", "lr-build-*",
                                "latex-renderer-authentication-recovery-finish.service")
        require(not self.ctl("list-units", "--no-legend", "--plain", "--state=activating,active,deactivating",
                             *patterns).strip(), "Wait for the current host job to finish.")
        for attempt in range(6):
            if not self.ctl("list-jobs", "--no-legend", "--no-pager", *patterns, *UNITS).strip():
                break
            if attempt == 5:
                raise Unsettled("Wait for queued host jobs to finish.")
            time.sleep(0.2)
        # Released helpers use unnamed transient services. Check their cgroups
        # even when only a descendant of the original process remains.
        services = self.ctl("list-units", "--no-legend", "--plain",
                            "--state=activating,active,deactivating", "run-*.service")
        if services.strip():
            names = [line.split()[0] for line in services.splitlines() if line.strip()]
            command = self.ctl("show", "--property=ExecStart,ControlGroup", *names)
            require(str(HELPER) not in command, "Wait for the Updater helper service to finish.")
        for process in Path("/proc").glob("[0-9]*"):
            try:
                if process.stat().st_uid:
                    continue
                args = (process / "cmdline").read_bytes().split(b"\0")
                if os.fsencode(HELPER) in args or b"updater-helper" in args:
                    raise Busy("Wait for the Updater helper service to finish.")
            except (FileNotFoundError, ProcessLookupError):
                continue

    def selection(self):
        self.rt.check_code_tree(str(APP / "updater/bootstrap-v1"), self.rt.BOOTSTRAP_V1)
        program = """
          import { UpdaterSlots } from '/opt/latex-renderer/updater/bootstrap-v1/updater-slots.mjs';
          const slots = new UpdaterSlots('/opt/latex-renderer/updater', 0);
          const state = await slots.state();
          await slots.verify(state.current);
          console.log(JSON.stringify(state));
        """
        state = json.loads(self.run("/usr/lib/n624-latex/runtime/bin/node", "--input-type=module", "-e", program))
        require(state["candidate"] is None and state["pending"] is None,
                "Finish independent Updater activation or recovery first.")
        if self.record and self.record["phase"] != "complete":
            require(state == self.record["slot"], "Restore the recorded Updater selection first.")
        return state

    def units(self, names=UNITS):
        for attempt in range(6):
            output = self.ctl("show", "--all", "--property=Id,ActiveState,LoadState,UnitFileState,MainPID,"
                              "RequiredBy,BoundBy,ConsistsOf,TriggeredBy", *names)
            if attempt == 5 or not {"ActiveState=activating", "ActiveState=deactivating"}.intersection(output.splitlines()):
                break
            time.sleep(0.2)
        result = {}
        retry = self.record and self.record["phase"] != "complete"
        for block in output.strip().split("\n\n"):
            fields = dict(line.split("=", 1) for line in block.splitlines())
            name = fields["Id"]
            # A finished backup can retain a failure after a refused update, and a
            # periodic check after a network error. Their next run starts over.
            # WORK is drained, and restoration starts only its triggers.
            idle = (name in REPEATED and fields["LoadState"] == "loaded" and fields.get("MainPID") == "0")
            require(fields["LoadState"] in ("loaded", "not-found") and
                    (fields["ActiveState"] in ("active", "inactive") or
                     ((retry or idle) and fields["ActiveState"] == "failed")), f"Check {name} before retrying.")
            edges = sorted({unit for key in ("RequiredBy", "BoundBy", "ConsistsOf", "TriggeredBy")
                            for unit in fields.get(key, "").split()
                            if not any(fnmatch.fnmatchcase(unit, pattern) for pattern in INSTANCES)})
            result[name] = {"active": fields["ActiveState"] == "active", "enabled": fields.get("UnitFileState"),
                            "failed": fields["ActiveState"] == "failed",
                            "edges": edges,
                            "loaded": fields["LoadState"] == "loaded", "pid": int(fields.get("MainPID", 0))}
        require(set(result) == set(names), "Incomplete unit state.")
        return result

    def query(self, slot, pid, ready=False, *, notify=False):
        # Bound the entire response, including incremental reads.
        def expired(*_):
            raise TimeoutError("Controller state request timed out.")
        previous = signal.signal(signal.SIGALRM, expired)
        try:
            signal.alarm(25)
            return self.controller(slot, pid, ready, notify)
        finally:
            signal.alarm(0)
            signal.signal(signal.SIGALRM, previous)

    def controller(self, slot, pid, ready, notify):
        token = self.read(Path("/etc/latex-renderer/secrets/update-manager-token")).decode().strip()
        require(len(token) >= 32, "Check the Update Manager credential.")
        with socket.socket(socket.AF_UNIX) as client:
            client.settimeout(20)
            client.setsockopt(socket.SOL_SOCKET, socket.SO_PASSCRED, 1)
            client.connect(SOCKET)
            peer, uid, _ = struct.unpack("3i", client.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
            listener = self.units([LISTENER])[LISTENER]["active"]
            if listener:
                # Node may call listen again on PID 1's descriptor. Until a new
                # controller does, the socket still names its predecessor.
                if (peer, uid) not in ((1, 0), (pid, self.user.pw_uid)):
                    raise Unsettled("Expected a supervised listener.")
            else:
                require((peer, uid) == (pid, self.user.pw_uid), "Expected the supervised controller peer.")
            body = b'{"channel":"stable","mode":"notify","preflight":true}' if notify else b""
            method = "POST /v1/policy" if notify else "GET /v1/state"
            client.sendall((f"{method} HTTP/1.0\r\nAuthorization: Bearer {token}\r\n"
                            f"Content-Type: application/json\r\nContent-Length: {len(body)}\r\n\r\n").encode() + body)
            # Check the sender of the actual response even for a listener
            # created by PID 1. Leave the HTTP bytes for HTTPResponse.
            _, controls, _, _ = client.recvmsg(1, socket.CMSG_SPACE(12), socket.MSG_PEEK)
            require(any(level == socket.SOL_SOCKET and kind == socket.SCM_CREDENTIALS
                        and struct.unpack("3i", value)[:2] == (pid, self.user.pw_uid)
                        for level, kind, value in controls), "Controller response identity changed.")
            response = http.client.HTTPResponse(client)
            response.begin()
            check_response(response, notify)
            data = response.read(LIMIT + 1)
            require(len(data) <= LIMIT, "Controller state exceeds the service limit.")
            state = json.loads(data)
        if notify:
            require(state["mode"] == "notify", "Check controller admission.")
            return state
        updater = state["updater"]
        require(pid > 0 and state["activeOperationId"] is None and state["persistenceError"] is None
                and updater["status"] == "ready" and not updater["pending"]
                and updater["running"]["slotId"] == updater["selectedSlotId"] == slot
                and (not ready or state["policy"]["mode"] == self.ready_mode), "Wait for a ready, idle controller.")
        if state["lastError"] is not None:
            self.state("compare", [state["lastOperationId"], state["lastError"]])
        process = Path("/proc") / str(pid)
        require(process.stat().st_uid == self.user.pw_uid and
                self.units([MANAGER])[MANAGER]["pid"] == pid, "Controller identity changed.")
        if ready:
            require(os.readlink(process / "cwd") == str(APP / "updater/slots" / slot),
                    "Expected the selected controller process.")
        return state["policy"]

    def pending_restore(self):
        """Whether the return to automatic is pending. None if updates are automatic already."""
        path = POLICY.parent / "preflight-policy.json"
        try:
            with self.rt.open_sealed(str(path)) as (_, fd):
                info = os.fstat(fd)
                if info.st_size > 512 or info.st_nlink != 1 or stat.S_IMODE(info.st_mode) != 0o644:
                    raise ValueError()
                raw = os.read(fd, 513)
                entry = json.loads(raw)
                if (not isinstance(entry, dict) or set(entry) != {"version", "mode", "id", "at"}
                        or type(entry["version"]) is not int or entry["version"] != 1 or entry["mode"] != "automatic"
                        or not re.fullmatch("[a-f0-9]{32}", entry["id"]) or encode(entry) != raw
                        or not re.fullmatch(r"[0-9-]{10}T[0-9:]{8}\.[0-9]{3}Z", entry["at"])):
                    raise ValueError()
                datetime.strptime(entry["at"], "%Y-%m-%dT%H:%M:%S.%fZ")
            receipt = entry["id"]
        except FileNotFoundError:
            receipt = None
        except (OSError, ValueError, TypeError):
            print("Ignoring invalid preflight policy record.", flush=True)
            receipt = None
        return self.state("pending", receipt)

    def close_admission(self):
        # Released controllers serialize /v1/policy with startOperation. Commit
        # through the running owner before exposing the first incomplete phase.
        refresh = PREFIX + "update-refresh.timer"
        current = self.units((*TRANSPORT, refresh))
        if self.record.pop("restartController", False):
            return self.restart_for_policy()
        if any(unit["active"] for unit in current.values()):
            if not current[MANAGER]["active"]:
                self.start(MANAGER)
            try:
                self.wait_controller(notify=True)
            except ActivationPending:
                # The first POST after activation needs the lock we hold.
                # Retain the original snapshot across a partial transport stop.
                # Every published preflight understands restartController, so it needs no version check.
                atomic(POLICY / "intent.json", encode(dict(self.record, restartController=True)), 0o600)
                return self.restart_for_policy()
        else:
            self.state("notify")
        self.confirm_admission()

    def confirm_admission(self):
        self.state("confirm")
        current = self.units([MANAGER])[MANAGER]
        if current["active"]:
            slot = self.record["slot"]["current"]
            require(self.query(slot, current["pid"])["mode"] == "notify", "Check controller admission.")

    def restart_for_policy(self):
        self.selection()
        self.state()
        self.idle()
        self.fence(WORK + TRANSPORT, True)
        current = self.units()
        require(not any(current[name]["active"] for name in WORK), "Wait for host maintenance to finish.")
        if current[MANAGER]["active"]:
            self.query(self.record["slot"]["current"], current[MANAGER]["pid"])
        self.stop(TRANSPORT)
        try:
            self.selection()
            self.fence(TRANSPORT, False)
            if self.record["units"][LISTENER]["active"]:
                self.start(LISTENER)
            self.start(MANAGER)
            pid = self.wait_controller(ready=False)
            self.query(self.record["slot"]["current"], pid, notify=True)
            self.confirm_admission()
        except Exception:
            try:
                self.fence(TRANSPORT, True)
            finally:
                self.stop(TRANSPORT)
            raise

    def affected(self, units):
        # Follow the effective reverse dependencies, including compact-mode
        # substitutions of sockets for services and activation of dependents.
        affected = set(UNITS) - set(DEPENDENTS + SOCKETS)
        affected.add(SOCKETS[0])
        pending = list(affected)
        while pending:
            name = pending.pop()
            for unit in units[name].get("edges", ()):
                require(unit in units, f"Check the additional host dependency {unit}.")
                if unit not in affected:
                    affected.add(unit)
                    pending.append(unit)
        return sorted(affected)

    def selected(self, names):
        return tuple(name for name in names if name in self.record.get("affected", UNITS) or name in RECOVERY)

    def managed_release(self, root):
        version = json.loads(self.read(Path(root) / ".latex-renderer-release.json"))["version"]
        if version in self.rt.PREFLIGHT_VERSIONS:
            return False
        match = re.fullmatch(rf"({self.rt.VERSION})(?:-rc\.[1-9][0-9]*)?", version)
        require(match and tuple(map(int, match[1].split("."))) > (1, 7, 8), "Check the installed application release.")
        return True

    def snapshot(self):
        units = self.units()
        require(units[MANAGER]["loaded"] and not any(units[name]["active"] for name in WORK),
                "Wait for refresh, activation and maintenance to finish.")
        slot = self.selection()
        policy = self.state()
        if units[MANAGER]["active"]:
            require(policy == self.query(slot["current"], units[MANAGER]["pid"]), "Controller state changed.")
        with self.rt.open_sealed(str(APP / "current"), stat.S_ISDIR, links=self.rt.release_links(str(APP))) as (root, _):
            self.managed = self.managed_release(root)
            require(self.record or not self.managed,
                    "This preflight requires an installed v1.7.4 through v1.7.8 application.")
            self.rt.check_recovery_release(root)
        self.idle()
        return {"policyVersion": 1, "package": self.package["version"], "units": units, "slot": slot,
                "policy": policy, "release": root, "files": {}, "affected": self.affected(units)}

    def save(self, phase=None):
        record = self.record if phase is None else dict(self.record, phase=phase)
        atomic(RECORD, encode(record), 0o600)
        self.record = record

    def fence(self, names, install):
        for name in self.selected(names):
            path = SYSTEM / (name + ".d") / "90-update-preflight.conf"
            if install:
                self.directory(path.parent)
                if os.path.lexists(path):
                    require(self.read(path) == FENCE, "Check the preflight unit override.")
                    reconcile(path, digest(FENCE), 0o644)
                else:
                    atomic(path, FENCE, 0o644)
            elif path.parent.exists():
                with self.rt.open_sealed(str(path.parent), stat.S_ISDIR):
                    if path.exists():
                        require(self.read(path) == FENCE, "Check the preflight unit override.")
                    remove(path)
        self.ctl("daemon-reload")

    def stop(self, names, timeout=45):
        loaded = [name for name in self.selected(names) if self.record["units"][name]["loaded"]]
        if loaded:
            self.ctl("stop", *loaded, timeout=timeout)

    def cancel(self):
        jobs = self.ctl("list-jobs", "--no-legend", "--no-pager", *self.selected(FENCED), *INSTANCES, timeout=10)
        ids = [line.split()[0] for line in (jobs or "").splitlines() if line.strip()]
        if ids:
            require(all(job.isdecimal() for job in ids), "Check queued host jobs.")
            self.ctl("cancel", *ids, timeout=10)

    def cleanup(self):
        try:
            self.cancel()
        finally:
            try:
                self.drain()
            except (Busy, subprocess.SubprocessError):
                self.cancel()
                self.drain()

    def drain(self):
        self.stop(TRIGGERS + (LISTENER,))
        instances = self.ctl("list-units", "--no-legend", "--plain", "--state=active,activating,deactivating", *INSTANCES)
        if instances:
            self.ctl("stop", *(line.split()[0] for line in instances.splitlines() if line.strip()), timeout=45)
        self.stop(WORK + (MANAGER, IMAGE, OUTPUT) + DEPENDENTS, DRAIN_SECONDS)
        self.idle()
        require(not any(unit["active"] for unit in self.units(self.selected(UNITS)).values()), "Host services are still draining.")

    def resume_services(self):
        """Restart the original services after an unsuccessful drain, before any host file changed.

        The Updater and maintenance stay fenced, so the recorded snapshot
        remains valid for the retry. A unit that is still stopping starts afterwards.
        """
        names = SOCKETS + (IMAGE, OUTPUT) + DEPENDENTS
        try:
            self.selection()
            self.fence(names, False)
            active = [name for name in self.selected(names) if self.record["units"][name]["active"]]
            if active:
                self.ctl("start", "--no-block", *active)
        except (Busy, OSError, ValueError, subprocess.SubprocessError):
            print("Some services could not be restarted and stay stopped until preflight completes.", flush=True)

    def reclaim_runtime_stages(self):
        # Python's tempfile module uses only a-z, 0-9 and _ in generated names.
        with self.rt.open_sealed(str(APP), stat.S_ISDIR) as (_, fd):
            for name in os.listdir(fd):
                if not re.fullmatch(r"\.preflight-runtime-[a-z0-9_]{8}", name):
                    continue
                info = os.stat(name, dir_fd=fd, follow_symlinks=False)
                if (stat.S_ISDIR(info.st_mode) and info.st_uid == 0
                        and stat.S_IMODE(info.st_mode) in (0o700, 0o2700)):
                    shutil.rmtree(name, dir_fd=fd)

    def stage_verifier(self, stack):
        path = SOURCE / "install-github-cli.py"
        installer = {"__name__": "installer", "__file__": str(path)}
        exec(compile(self.read(path), str(path), "exec"), installer)
        return stack.enter_context(installer["prepare"](self.rt, self.rt.GH))

    def check_runtime(self):
        if not self.rt.independent_runtime():
            return
        record = self.rt.LIBEXEC + "/latex-renderer-runtime.json"
        expected = "the registered packages"
        try:
            if os.path.lexists(record):
                with self.rt.GenerationPins() as pins:
                    self.rt.registered_tools(pins, record, self.rt.LOCAL_BIN)
                return
            policy = self.rt.runtime_policy(self.rt.SERVER + "/node-runtime.json")
            expected = f"Node.js {policy['version']} and Corepack {policy['corepack']['version']}"
            with tempfile.TemporaryDirectory(dir=APP, prefix=".preflight-runtime-") as stage:
                self.rt.register_runtime(record, *self.rt.verified_runtime(stage, policy))
        except (OSError, ValueError, tarfile.TarError) as error:
            raise RegistrationError(
                f"Could not verify {self.rt.LOCAL_BIN}/node and {self.rt.LOCAL_BIN}/corepack "
                f"against {expected}. {str(error).rstrip('.')}. See {GUIDE}"
            ) from None

    def host_tools_current(self):
        try:
            with self.rt.GenerationPins() as pins:
                tools = self.record["tools"]
                self.rt.check_tool_generation(tools, pins, mounted=False)
                sync(Path(tools))
                sync(Path(tools).parent)
                alias, package, links, expected = self.rt.build_tools(pins)
                with self.rt.open_sealed(alias, links=links, executable=True) as (_, fd):
                    self.rt.check_node_digest(fd, expected)
                    node = self.rt.sha256(fd)
                if node != digest(self.read(Path(tools) / "node")):
                    return False
                if any(digest(self.read(Path(tools) / "package" / Path(path).relative_to(package.tree.root))) != value
                       for path, value in package.tree.digests.items()):
                    return False
                gh = Path(self.rt.GH)
                return (stat.S_IMODE(gh.lstat().st_mode) == 0o755 and
                        digest(self.read(gh)) == self.record["files"][str(gh)] and
                        all(self.read(path) == data for path, data in self.bindings(tools).items()))
        except (FileNotFoundError, ValueError):
            return False

    def tools(self):
        with self.rt.GenerationPins() as pins:
            alias, package, links, expected = self.rt.build_tools(pins)
            with self.rt.open_sealed(alias, links=links, executable=True) as (_, fd):
                self.rt.check_node_digest(fd, expected)
                self.rt.check_setup_node(fd, pins)
                node = self.rt.sha256(fd)
            files = {"node": node, "gh": digest(self.read(Path(self.rt.GH)))}
            require(files["gh"] == self.package["verifier"][os.uname().machine],
                    "Reinstall the regular GitHub CLI verifier from the signed package.")
            for path, checksum in package.tree.digests.items():
                files["package/" + str(Path(path).relative_to(package.tree.root))] = checksum
            entry = "package/" + str(Path(package.entry).relative_to(package.tree.root))
            argument = shlex.quote("/usr/local/bin/" + entry)
            wrapper = f'#!/bin/sh\nexec /usr/local/bin/node {argument} "$@"\n'.encode()
            files["corepack"] = digest(wrapper)
            root = APP / "legacy-tools"
            self.directory(root)
            target = root / digest(encode(files))
            if not target.exists():
                with tempfile.TemporaryDirectory(dir=root) as temp:
                    stage = Path(temp) / "tools"
                    stage.mkdir()
                    shutil.copytree(package.tree.root, stage / "package")
                    with self.rt.open_sealed(alias, links=links, executable=True) as (_, fd):
                        shutil.copyfile(f"/proc/self/fd/{fd}", stage / "node")
                    shutil.copyfile(self.rt.GH, stage / "gh")
                    atomic(stage / "corepack", wrapper, 0o755)
                    for name, checksum in files.items():
                        path = stage / name
                        path.chmod(0o644 if name.startswith("package/") else 0o755)
                        with self.rt.open_sealed(str(path)) as (_, fd):
                            require(self.rt.sha256(fd) == checksum, "Host tools changed during publication.")
                            os.fsync(fd)
                    for directory, _, _ in os.walk(stage, topdown=False):
                        os.chmod(directory, 0o755)
                        sync(directory)
                    stage.rename(target)
            sync(target)
            sync(root)
            self.rt.check_tool_generation(str(target), pins, mounted=False)
            with self.rt.open_sealed(str(target / "node"), executable=True) as (_, fd):
                self.run(f"/proc/self/fd/{fd}", str(target / entry), "--version", pass_fds=(fd,))
            return str(target)

    def installed(self):
        # An installed or notify retry can use the durable publication. Check
        # every journal entry, including modes, before skipping the installer.
        if not self.record["files"] or not self.host_tools_current():
            return False
        try:
            for name, expected in self.record["files"].items():
                path = Path(name)
                if (digest(self.read(path)) != expected or
                        stat.S_IMODE(path.lstat().st_mode) != self.file_mode(path)):
                    return False
                reconcile(path, expected, self.file_mode(path))
        except FileNotFoundError:
            return False
        self.rt.mutation_permissions()
        self.ctl("daemon-reload")
        return True

    def file_mode(self, path):
        executable = str(path) == self.rt.GH or path.suffix in (".py", ".sh") or path.name.endswith("-helper")
        return 0o755 if executable else 0o644

    def policy_batch(self, action, files=None, capture=()):
        # The installer holds the same provisioning lock from its preflight and
        # journal checks through commit, so the two publishers never interleave.
        program = """
          import {hostPolicyJournal, policyRoot, withHostMutationPolicyLock} from '/usr/lib/n624-latex/server/deploy/scripts/host-mutation-boot.mjs';
          import {readFileSync} from 'node:fs';
          const [root, uid] = [policyRoot, 0];
          const {action, files, capture} = JSON.parse(readFileSync(0, 'utf8'));
          await withHostMutationPolicyLock(async () => {
            const journal = await hostPolicyJournal(root, uid);
            if (journal.owner && journal.owner !== 'preflight')
              throw new Error('Resume the host policy installer first');
            if (action === 'restore') await journal.restore();
            else if (action === 'commit') await journal.commit();
            else {
              if (!journal.owner) await journal.begin('preflight', [...capture, ...Object.keys(files)]);
              for (const [path, {data, mode}] of Object.entries(files))
                await journal.publish(path, Buffer.from(data, 'base64'), mode);
            }
          }, root, uid);
        """
        plan = {str(path): {"data": base64.b64encode(data).decode(), "mode": self.file_mode(path)}
                for path, data in (files or {}).items()}
        self.run("/usr/lib/n624-latex/runtime/bin/node", "--input-type=module", "-e", program,
                 input=json.dumps({"action": action, "files": plan, "capture": [str(path) for path in capture]}),
                 timeout=120)

    def restorable_verifier(self):
        """Record the previous GitHub CLI only when it is a sealed regular file."""
        try:
            info = os.lstat(self.rt.GH)
        except FileNotFoundError:
            return (self.rt.GH,)
        if stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid() and info.st_nlink == 1 and not info.st_mode & 0o022:
            return (self.rt.GH,)
        # An unchecked link or file is not restored. Failure keeps the
        # verified replacement and the paused record, and retry converges.
        return ()

    def publish(self):
        # Start the shared journal before replacing the verifier, so a later
        # failure restores the previous sealed GitHub CLI with the policy.
        self.policy_batch("begin", capture=self.restorable_verifier())
        self.record["verifier"] = "installing"
        self.save()
        self.install_verifier()
        self.record["verifier"] = "verified"
        tools = self.tools()
        self.record["tools"] = tools
        self.record["files"][self.rt.GH] = digest(self.read(Path(tools) / "gh"))
        self.rt.mutation_permissions()
        self.directory(APP / "generation-locks")
        self.directory(LIB)
        inputs = {
            LIB / "privileged-runtime.py": "privileged-runtime.py",
            LIB / "install-github-cli.py": "install-github-cli.py",
            LIB / "latex-renderer-update-helper": "update-manager-helper-launcher.sh",
            POLICY / "host-mutation-boot.mjs": "host-mutation-boot.mjs",
            POLICY / "mutation-lock.mjs": "mutation-lock.mjs",
            APP / "updater/bootstrap-v1/mutation-lock.mjs": "mutation-lock.mjs",
        }
        for name in ("activation", "transport", "slot-entry"):
            inputs[LIB / f"latex-renderer-updater-{name}.mjs"] = f"updater-{name}.mjs"
        files = {path: self.read(SOURCE / name) for path, name in inputs.items()}
        files[POLICY / "host-mutation-boot.sh"] = (
            b'#!/bin/sh\nexec /usr/bin/python3 -I -B -S /usr/local/libexec/privileged-runtime.py host-boot "$@"\n')
        files.update({SYSTEM / name: content.replace("@TOOLS@", tools).encode()
                      for name, content in self.package["units"].items()})
        files[POLICY / "policy-version"] = b"1\n"
        files[POLICY / "host-tools-v1-ready"] = b"1\n"
        if (self.record.get("previousTools") and
                json.loads(self.read(POLICY / "last-verified.json"))["package"] == self.package["version"]):
            # A tool refresh cannot replace a later guard or Updater installation.
            files = self.bindings(tools)
        for path, data in files.items():
            self.directory(path.parent)
            self.record["files"][str(path)] = digest(data)
        self.record["package"] = self.package["version"]
        self.save()
        self.policy_batch("publish", files)
        for path, expected in self.record["files"].items():
            require(digest(self.read(Path(path))) == expected, "Verify installed host policy files.")
            reconcile(Path(path), expected, self.file_mode(Path(path)))
        self.ctl("daemon-reload")

    def bindings(self, tools):
        return {SYSTEM / name: content.replace("@TOOLS@", tools).encode()
                for name, content in self.package["units"].items() if "@TOOLS@" in content}

    def restore_policy(self):
        self.policy_batch("restore")
        previous = self.record.get("previousTools")
        if previous:
            verified = json.loads(self.read(POLICY / "last-verified.json"))
            gh = self.read(Path(previous) / "gh")
            require(verified["files"][self.rt.GH] == digest(gh), "Verify the previous GitHub CLI.")
            atomic(Path(self.rt.GH), gh, 0o755)
        self.ctl("daemon-reload")

    def start(self, *names, timeout=45):
        self.selection()
        self.ctl("start", *names, timeout=timeout)

    def wait_controller(self, *, notify=False, ready=True):
        deadline = time.monotonic() + 30
        while True:
            try:
                pid = self.units([MANAGER])[MANAGER]["pid"]
                require(pid > 0, "Wait for the controller process.")
                self.query(self.record["slot"]["current"], pid, ready and not notify, notify=notify)
                return pid
            except (ConnectionError, FileNotFoundError, Unsettled) as error:
                if time.monotonic() >= deadline:
                    if isinstance(error, Unsettled):
                        raise
                    raise Busy("Controller readiness timed out.") from None
                time.sleep(0.25)

    def ready(self):
        original = self.record["units"]
        self.selection()
        self.fence(TRANSPORT + RECOVERY, False)
        if original[LISTENER]["active"]:
            self.start(LISTENER)
        self.start(MANAGER)
        self.wait_controller()
        self.selection()
        if not any(original[name]["active"] for name in TRANSPORT):
            self.stop((MANAGER,))

    def restore(self):
        original = self.record["units"]
        self.selection()
        self.fence((IMAGE, OUTPUT) + DEPENDENTS + SOCKETS, False)
        current = self.units()
        for name in self.selected(UNITS):
            enabled = original[name]["enabled"]
            if enabled in ("enabled", "disabled") and current[name]["enabled"] != enabled:
                self.ctl("enable" if enabled == "enabled" else "disable", name)
        # A running socket-activated Image Manager needs its listener first.
        for group in (SOCKETS, (IMAGE, OUTPUT), DEPENDENTS):
            active = [name for name in self.selected(group) if original[name]["active"]]
            if active:
                self.start(*active, timeout=90)
        remaining = tuple(name for name in TRIGGERS if name not in SOCKETS)
        self.selection()
        self.fence(remaining + WORK, False)
        active = [name for name in remaining if original[name]["active"]]
        if active:
            self.start(*active, timeout=30)
        self.selection()
        names = self.selected(TRIGGERS + TRANSPORT + (IMAGE, OUTPUT) + DEPENDENTS)
        try:
            restored = self.units(names)
        except Busy as error:
            raise RestoreMismatch(str(error)) from error
        # A request or a persistent timer can wake an idle service immediately.
        # Verify its trigger and enablement even when the process comes and goes.
        demand = {name.removesuffix(".socket") + ".service" for name in names
                  if name.endswith(".socket") and original[name]["active"]}
        if original[PREFIX + "update-refresh.timer"]["active"]:
            demand.update((MANAGER, IMAGE))
        if any(original[PREFIX + timer]["active"] for timer in ("image-refresh.timer", "image-operation-watchdog.timer")):
            demand.add(IMAGE)
        for name in names:
            if (restored[name].get("failed") or restored[name]["enabled"] != original[name]["enabled"] or
                    (name not in demand and restored[name]["active"] != original[name]["active"])):
                raise RestoreMismatch(f"Check the restored state of {name}.")

    def execute(self):
        with ExitStack() as stack:
            helper = self.admit(stack)
            self.reclaim_runtime_stages()
            self.check_backup_upload()
            verifier = stack.enter_context(ExitStack())
            try:
                self.check_runtime()
                self.install_verifier = self.stage_verifier(verifier)
            except Exception:
                self.fences = any(SYSTEM.glob("*/90-update-preflight.conf"))
                self.paused_services = self.fences or (
                    self.record and self.record["phase"] in ("fenced", "quiesced", "installed", "notify"))
                raise
            if self.record is None or self.record["phase"] == "complete":
                if self.record and self.record.get("tools"):
                    if (self.record["package"] == self.package["version"]
                            and not (POLICY / "intent.json").exists() and self.installed()
                            and not any(SYSTEM.glob("*/90-update-preflight.conf"))):
                        return
                    self.pending["previousTools"] = self.record["tools"]
                    self.pending["files"] = dict(self.record["files"])
                    archive = POLICY.parent / "host-policy-verified.json"
                    if archive.exists():
                        for path, entry in json.loads(self.read(archive)).items():
                            self.pending["files"][path] = digest(base64.b64decode(entry["data"]))
                    atomic(POLICY / "last-verified.json", encode(self.record), 0o600)
                intent = POLICY / "intent.json"
                if intent.exists():
                    raw = self.read(intent)
                    reconcile(intent, digest(raw), 0o600)
                    self.record = json.loads(raw)
                    self.check_package(self.record)
                    require(self.record["slot"] == self.pending["slot"] and
                            self.record["release"] == self.pending["release"], "Check preflight intent.")
                else:
                    self.record = dict(self.pending, helper=helper, phase="started")
                    if not self.managed and self.record["policy"]["mode"] == "automatic":
                        self.record["policySwitch"] = {
                            "version": 1, "mode": self.record["policy"]["mode"], "id": os.urandom(16).hex(),
                            "at": datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
                        }
                    if self.managed:
                        # Every released helper refuses an Apply from here on. Earlier
                        # controllers do not check the markers themselves.
                        self.save("started")
                    atomic(intent, encode(self.record), 0o600)
                # Managed refreshes rely on the mutation lock, durable fences and admission markers.
                if not self.managed:
                    # The old controller rewrites state.json from memory. Keep the receipt outside it.
                    if self.record.get("policySwitch") and self.record["policy"]["mode"] == "automatic":
                        atomic(POLICY.parent / "preflight-policy.json", encode(self.record["policySwitch"]), 0o644)
                    self.close_admission()
                self.save("started")
            else:
                print("Resuming update preflight at", self.record["phase"], flush=True)
                self.managed = self.managed_release(self.record["release"])
                require(set(self.affected(self.units())).issubset(self.record["affected"]),
                        "Check changed host dependencies before retrying.")
            phase = PHASES.index(self.record["phase"])
            self.fence(FENCED, True)
            if phase == 0:
                self.save("fenced")
            draining = phase < 2
            try:
                # Replay the physical barriers even after reboot or a partial restore.
                # Check again after reload before stopping a controller that
                # may have been active during the first fence publication.
                current = self.units()
                require(not any(current[name]["active"] for name in WORK), "Wait for host maintenance to finish.")
                if current[MANAGER]["active"]:
                    self.query(self.record["slot"]["current"], current[MANAGER]["pid"])
                print("Stopping services. A running render can take up to 15 minutes to finish.", flush=True)
                try:
                    self.drain()
                except KeyboardInterrupt:
                    raise Busy("Interrupted while stopping services.") from None
                draining = False
                with self.rt.open_sealed(str(APP / "current"), stat.S_ISDIR, links=self.rt.release_links(str(APP))) as (root, _):
                    require(root == self.record["release"], "Restore the recorded application release first.")
                if phase < 2:
                    self.save("quiesced")
                self.selection()
                if phase < 3 or self.record["package"] != self.package["version"] or not self.installed():
                    self.publish()
                verifier.close()
                if phase < 3:
                    self.save("installed")
                self.ready_mode = self.state("read" if self.managed else "notify")["mode"]
                self.save("notify")
                self.ready()
                self.restore()
                atomic(POLICY / "completing", b"1\n", 0o600)
                remove(POLICY / "intent.json")
                self.save("complete")
                self.policy_batch("commit")

            except RestoreMismatch:
                # Keep the verified policy and running services. Block new
                # maintenance until retry reconciles the original snapshot.
                self.fence(WORK + TRANSPORT, True)
                raise
            except Exception:
                try:
                    self.fence(FENCED, True)
                finally:
                    try:
                        if self.record["phase"] in ("notify", "complete"):
                            self.cleanup()
                    finally:
                        self.restore_policy()
                if draining:
                    self.resume_services()
                raise
            remove(POLICY / "completing")


def completion_message(package, pending):
    key = "preflightAutomatic" if pending is None else "policyPreflight" if pending else "preflightNotifyOnly"
    configured = os.environ.get("PREFLIGHT_LOCALE", "")
    languages = os.environ.get("PREFLIGHT_LANGUAGES", "").split(":")
    if not re.match(r"^(C|POSIX)([.@]|$)", configured, re.I):
        for tag in [*languages, configured]:
            tag = re.split("[.@]", tag.lower().replace("_", "-"))[0]
            lang = tag.split("-")[0]
            if lang == "en":
                break
            if lang == "zh" and not re.search("-(hant|hk|mo|tw)", tag):
                lang = "zh-CN"
            message = package.get("messages", {}).get("no" if lang == "nb" else lang, {}).get(key)
            if message:
                return message
    if pending is None:
        return "Preflight complete. Automatic updates are enabled."
    if pending:
        return ("Preflight switched updates to notify only. Automatic updates resume "
                "after the application and Updater both succeed.")
    return "Preflight complete. Updates remain set to notify only."


def main(runtime):
    def message(status, error):
        if host and host.paused_services:
            phase = host.record["phase"] if host.record else "unknown"
            fences = "Maintenance fence files are present. " if host.fences else ""
            return (f"The earlier preflight is still paused (recorded phase: {phase}). "
                    f"{fences}Affected services may be stopped.\n{error}\n{RETRY}")
        if isinstance(error, RegistrationError):
            return f"{status} {error}"
        detail = str(error).rstrip(".")
        return f"{status} {detail}. {RETRY}" if detail else f"{status} {RETRY}"

    host = None
    try:
        host = Preflight(runtime)
        host.execute()
        pending = host.pending_restore()
    except (Busy, TimeoutError, subprocess.TimeoutExpired, runtime.GenerationBusy) as error:
        paused = ((POLICY / "intent.json").exists() or (POLICY / "completing").exists()
                  or (RECORD.exists() and (not host or not host.record or host.record["phase"] != "complete")))
        status = "Update preflight paused." if paused else "Update preflight unavailable."
        raise runtime.GenerationBusy(message(status, error)) from None
    except (OSError, ValueError, KeyError, TypeError, tarfile.TarError,
            subprocess.SubprocessError, http.client.HTTPException) as error:
        raise ValueError(message("Update preflight paused.", error)) from None
    print(completion_message(host.package, pending))
