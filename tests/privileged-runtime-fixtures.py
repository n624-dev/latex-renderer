"""Filesystem and process fixtures for the privileged runtime and installer."""
import errno
import fcntl
import functools
import hashlib
import grp
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import shutil
import signal
import socket
import stat
import struct
import subprocess
import sys
import tarfile
import threading
import time
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

SCRIPTS = Path(__file__).resolve().parents[1] / "deploy" / "scripts"


ACTIVE = json.loads((SCRIPTS.parents[1] / "package.json").read_text())["version"]
MANAGED = ("8" if ACTIVE.startswith("7.") else "7") + ".2.3"
CANDIDATE = MANAGED + "-rc.1"


def load(name):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / (name + ".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


runtime = load("privileged-runtime")
installer = load("install-github-cli")


def predecessor(name, version="1.7.4"):
    return subprocess.check_output(["git", "show", f"v{version}:deploy/scripts/{name}"], text=True)


class HostFixture:
    """Model host ownership while using real filesystem entries and descriptors."""

    def __init__(self, *trusted_anchors):
        self.anchors = trusted_anchors
        self.owners = {}

    def __getattr__(self, name):
        return getattr(os, name)

    def fstat(self, fd):
        return self.host_stat(os.fstat(fd), os.readlink(f"/proc/self/fd/{fd}"))

    def stat(self, name, *, dir_fd=None, follow_symlinks=True):
        info = os.stat(name, dir_fd=dir_fd, follow_symlinks=follow_symlinks)
        path = name if dir_fd is None else os.path.join(os.readlink(f"/proc/self/fd/{dir_fd}"), name)
        return self.host_stat(info, path)

    def host_stat(self, info, path):
        fields = list(info)
        fields[4] = self.owners.get(path, 0)
        fields[5] = 0
        if path == "/" or any(anchor.startswith(path + "/") for anchor in self.anchors):
            fields[0] &= ~0o022
        return os.stat_result(fields, {"st_ctime_ns": info.st_ctime_ns, "st_mtime_ns": info.st_mtime_ns})


class FilesystemTest(unittest.TestCase):
    def setUp(self):
        self.addCleanup(os.umask, os.umask(0o022))
        self.root = Path(self.enterContext(TemporaryDirectory(prefix="runtime-test-")))
        self.host = HostFixture(str(self.root))
        self.enterContext(patch.object(runtime, "os", self.host))
        self.enterContext(patch.object(runtime, "RESTORE_STATE", str(self.root / "restore-state")))

    def write(self, path, content="", mode=0o644):
        target = self.root / path
        target.parent.mkdir(parents=True, exist_ok=True, mode=0o755)
        target.write_text(content)
        target.chmod(mode)
        return target


class RuntimeFixture(FilesystemTest):
    def setUp(self):
        super().setUp()
        self.enterContext(patch.multiple(runtime, APP=str(self.root), SERVER=str(self.root / "server"),
                                         LOCAL_BIN=str(self.root / "local"), LIBEXEC=str(self.root / "libexec")))

    def capture_launch(self):
        self.enterContext(patch.object(runtime.GenerationPins, "consume"))
        self.enterContext(patch.object(runtime, "retain_controller"))
        self.enterContext(patch.object(runtime, "drop_controller_credentials"))
        self.enterContext(patch.object(self.host, "fchdir"))
        self.enterContext(patch.object(self.host, "set_inheritable"))
        self.enterContext(patch.object(self.host, "get_inheritable", return_value=True))
        return self.enterContext(patch.object(self.host, "execve"))

    def install_transient_guard(self):
        self.write("libexec/privileged-runtime.py", f"""
import runpy, sys
assert sys.flags.isolated and sys.flags.dont_write_bytecode and sys.flags.no_site
fixture = runpy.run_path({str(Path(__file__).resolve())!r})
guard = fixture['runtime']
guard.APP = {runtime.APP!r}
guard.RESTORE_STATE = {runtime.RESTORE_STATE!r}
guard.LIBEXEC = {runtime.LIBEXEC!r}
guard.LOCAL_BIN = {runtime.LOCAL_BIN!r}
guard.os = fixture['HostFixture'](guard.APP)
guard.PREDECESSORS = {runtime.PREDECESSORS!r}
guard.RECOVERY_DISPATCH = {runtime.RECOVERY_DISPATCH!r}
guard.cli(sys.argv[1:])
""")

    def run_snapshot(self, argv, env, *, before=None):
        passed = tuple(int(fd) for fd in env.get("LATEX_RENDERER_GENERATION_FDS", "").split(",") if fd)
        self.assertEqual({call.args[0] for call in self.host.set_inheritable.call_args_list[-len(passed):] if call.args[1]},
                         set(passed))
        env = dict(env, TMPDIR=str(self.root))
        passed += tuple(int(fd) for fd in env.get("LATEX_RENDERER_ADMISSION_FDS", "").split(",") if fd)
        node = getattr(self, "selected", os.environ["FIXTURE_NODE"])
        flags = ["--import=" + before.as_uri()] if before else []
        return subprocess.run([node, *flags, *argv[1:]], env=env, pass_fds=passed,
                              capture_output=True, text=True, timeout=10)

    def compatible_release(self, release):
        scripts = release / "deploy/scripts"
        for name in ("host-mutation-boot", "mutation-lock", "configure-authentication", "server-setup-initial-host",
                     "server-setup-recovery", "image-manager-recovery", "host-runtime-generation", "refresh-host-runtime", "updater-slot-entry"):
            self.write(scripts / (name + ".mjs"), (SCRIPTS / (name + ".mjs")).read_text())
        self.write(release / ".latex-renderer-release.json", '{"version":"1.7.8"}')

    def updater(self):
        self.enterContext(patch.object(runtime, "MUTATION_PATH", str(self.write("mutation.lock", mode=0o440))))
        self.enterContext(patch.object(runtime.grp, "getgrnam", return_value=grp.struct_group(("latex-renderer", "", 0, []))))
        self.write("update-staging/update-helper.lock", mode=0o600)
        active = self.write("host-runtime/node-26.13.0-corepack-0.34.6/bin/node", mode=0o755)
        (self.root / "host-runtime/active").symlink_to(active.parent.parent.name)
        bootstrap = self.root / "updater/bootstrap-v1"
        self.bootstrap_files()
        controller = self.write("libexec/latex-renderer-updater-slot-entry.mjs",
                                (SCRIPTS / "updater-slot-entry.mjs").read_text())
        self.slot_fixture()
        self.write("libexec/latex-renderer-updater-transport.mjs")
        self.enterContext(patch.dict(os.environ, UPDATE_DEPLOY_USER="deploy",
                                     UPDATE_MANAGER_TOKEN_FILE=self.token))
        return active, bootstrap, controller

    def slot_fixture(self, contents="export {};", *, socket_capable=True, extra=None):
        files = {"deploy/scripts/" + name + ".mjs": contents for name in ("update-manager", "update-manager-helper")}
        if socket_capable:
            files["deploy/scripts/updater-socket-v1.mjs"] = "export const updaterSocketProtocol = 1;"
        files.update(extra or {})
        raw = json.dumps({"schemaVersion": 1, "requiredNodeMajor": 24, "version": "1.7.8", "commit": "a"*40,
                          "files": {name: {"bytes": len(body.encode()), "sha256": hashlib.sha256(body.encode()).hexdigest()}
                                    for name, body in files.items()}})
        slot = hashlib.sha256(raw.encode()).hexdigest()
        self.write("updater/state.json", json.dumps({"schemaVersion": 1, "current": slot, "candidate": None,
                                                   "pending": None, "previous": None}))
        base = self.root / "updater/slots" / slot
        self.write(base / "envelope.json", raw)
        for name, body in files.items():
            self.write(base / name, body)
        return base

    token = "/run/credentials/latex-renderer-update-manager.service/update-manager-token"

    def boot_fixture(self, generation="node-24.20.0-corepack-0.34.6"):
        self.selected = self.write(f"host-runtime/{generation or '.'}/bin/node", mode=0o755)
        shutil.copyfile(os.environ["FIXTURE_NODE"], self.selected)
        if generation is None:
            (self.root / "local").mkdir()
            (self.root / "local/node").symlink_to(self.selected)
        else:
            (self.root / "host-runtime/confirmed").symlink_to(generation)
        self.write("libexec/latex-renderer-updater-slot-entry.mjs", (SCRIPTS / "updater-slot-entry.mjs").read_text())
        boot = self.write("updater/host-mutation-v1/host-mutation-boot.mjs")
        release = self.root / "releases/first"
        self.compatible_release(release)
        self.enterContext(patch.dict(os.environ, LATEX_RENDERER_RECOVERY_RELEASE=str(release)))
        (self.root / "current").symlink_to(release)
        dep = self.write(release / "node_modules/.pnpm/dependency/index.js", "module.exports = 'verified';")
        (release / "node_modules/dependency").symlink_to(".pnpm/dependency")
        return boot, release, dep

    def legacy_release(self, release, version):
        self.extract_predecessor(release, version)
        self.write(release / ".latex-renderer-release.json", json.dumps({"version": version}))

    def bootstrap_files(self):
        for name in (*runtime.BOOTSTRAP_V1, "mutation-lock.mjs"):
            self.write("updater/bootstrap-v1/" + name, (SCRIPTS / name).read_text())

    def extract_predecessor(self, release, version):
        shutil.rmtree(release / "deploy")
        core = release / "packages/server-setup-core"
        if core.exists():
            shutil.rmtree(core)
        self.bootstrap_files()
        archive = subprocess.check_output([
            "git", "archive", f"v{version}", "deploy/scripts", "deploy/lan-https", "packages/server-setup-core",
        ])
        subprocess.run(["tar", "--no-same-permissions", "-xf", "-", "-C", release], input=archive, check=True)

    def package(self, base=Path("."), **metadata):
        entry = self.write(base / "corepack/dist/entrypoint.cjs")
        self.write(base / "corepack/dist/lib/check.cjs")
        self.write(base / "corepack/package.json", json.dumps({
            "name": "corepack", "version": "0.34.6",
            "bin": {"corepack": "./dist/entrypoint.cjs"},
        } | metadata))
        return entry


    def register_node(self, node):
        corepack = self.root / "corepack"
        entry = self.package()
        alias = self.root / "local/corepack"
        if not alias.exists():
            alias.symlink_to(entry)
        files = {str(path.relative_to(corepack)): hashlib.sha256(path.read_bytes()).hexdigest()
                 for path in corepack.rglob("*") if path.is_file()}
        registration = {
            "node": {"source": "fixture", "version": subprocess.check_output(
                [os.environ["FIXTURE_NODE"], "-p", "process.versions.node"], text=True).strip(), "path": str(node),
                     "sha256": hashlib.sha256(node.read_bytes()).hexdigest()},
            "corepack": {"source": "fixture", "version": "0.34.6", "path": str(corepack), "files": files},
        }
        self.write("libexec/latex-renderer-runtime.json", json.dumps(registration))
        return registration


class HostTools(RuntimeFixture):
    def test_manual_archive_uses_the_tag_specific_name_and_digest(self):
        for version, suffix in (("1.7.8", ".tar.gz"), (CANDIDATE, "-managed.tar.gz"),
                                ("1.7.10", "-managed.tar.gz")):
            with self.subTest(version=version):
                top = "latex-renderer-server-" + version
                name = top + suffix
                artifact = self.write("work/" + name, "signed")
                stage = self.root / version
                stage.mkdir()
                asset = {"name": name, "size": 6, "digest": "sha256:" + hashlib.sha256(b"signed").hexdigest()}
                metadata = {"tag_name": "v" + version, "immutable": True, "draft": False, "prerelease": "-rc." in version, "assets": [asset]}
                (stage / "release.json").write_text(json.dumps(metadata))
                with patch.object(runtime, "bootstrap_download"):
                    def verify():
                        return Path(runtime.bootstrap_archive(str(artifact.parent / top), str(stage), version))
                    (stage / "release.json").write_text(json.dumps({**metadata, "prerelease": not metadata["prerelease"]}))
                    with self.assertRaisesRegex(ValueError, "immutable"):
                        verify()
                    alternate = top + (".tar.gz" if name.endswith("-managed.tar.gz") else "-managed.tar.gz")
                    (stage / "release.json").write_text(json.dumps({**metadata, "assets": [asset, {"name": alternate}]}))
                    with self.assertRaisesRegex(ValueError, "immutable"):
                        verify()
                    metadata["assets"].append({"name": "SHA256SUMS"})
                    (stage / "release.json").write_text(json.dumps(metadata))
                    self.assertEqual(verify().read_bytes(), b"signed")
                    (stage / name).unlink()
                    artifact.write_bytes(b"change")
                    with self.assertRaisesRegex(ValueError, "checksum"):
                        verify()

    def test_manual_install_from_extracted_release(self):
        import base64
        deploy = self.root / "tmp" / "work"
        app = self.root / "opt" / "latex-renderer"
        app.parent.mkdir()
        version = "1.7.9"
        bundle = deploy / ("latex-renderer-server-" + version)
        self.enterContext(patch.object(runtime, "APP", str(app)))
        self.enterContext(patch.dict(os.environ, SUDO_USER="deploy", NODE_OPTIONS="--bad"))
        (self.root / "local").mkdir()
        binary = os.environ["FIXTURE_NODE"]
        node_version = subprocess.check_output([binary, "-p", "process.versions.node"], env={}, text=True).strip()
        cpu = {"x86_64": "x64", "aarch64": "arm64"}[os.uname().machine]
        node_name = f"node-v{node_version}-linux-{cpu}"
        # Use the real Node executable without spending time compressing it.
        node_archive = self.root / "node.tar.xz"
        with tarfile.open(node_archive, "w") as archive:
            archive.add(binary, arcname=node_name + "/bin/node", recursive=False)
        entry = self.package()
        corepack = self.root / "corepack.tgz"
        with tarfile.open(corepack, "w:gz") as archive:
            archive.add(self.root / "corepack", arcname="package")
        with node_archive.open("rb") as source:
            digest = hashlib.file_digest(source, "sha256").hexdigest()
        self.write(bundle / "deploy/apt/node-runtime.json", json.dumps({
            "version": node_version, "sha256": {"amd64": digest, "arm64": digest},
            "corepack": {"version": "0.34.6", "sha512": base64.b64encode(
                hashlib.sha512(corepack.read_bytes()).digest()).decode()},
        }))
        self.write(bundle / ".latex-renderer-release.json", json.dumps({
            "schemaVersion": 1, "version": version, "tag": "v" + version,
            "repository": "n624-dev/latex-renderer", "commit": "a"*40,
        }))
        for name in ("install-host.sh", "privileged-runtime.py"):
            self.write(bundle / "deploy/scripts" / name, (SCRIPTS / name).read_text())
        guard = bundle / "deploy/scripts/privileged-runtime.py"
        self.enterContext(patch.object(runtime, "__file__", str(guard)))
        artifact = bundle.with_name(bundle.name + "-managed.tar.gz")
        with tarfile.open(artifact, "w:gz") as archive:
            archive.add(bundle, arcname=bundle.name)
        metadata = self.write("release.json", json.dumps({
            "immutable": True, "draft": False, "prerelease": "-rc." in version, "tag_name": "v" + version,
            "assets": [{"name": artifact.name, "size": artifact.stat().st_size,
                        "digest": "sha256:" + hashlib.sha256(artifact.read_bytes()).hexdigest()}],
        }))
        # Never dispatch the mutable extracted copy after verification.
        self.write(bundle / "deploy/scripts/install-host.sh", "exit 99")
        self.host.owners[str(bundle)] = 1000
        self.host.owners[str(artifact)] = 1000
        args = ["deployment-driver", "install-host", str(bundle)]

        def download(url, target, limit):
            source = {"api.github.com": metadata, "nodejs.org": node_archive,
                      "registry.npmjs.org": corepack}[url.split("/")[2]]
            shutil.copyfile(source, target)

        def launch(pins, fd, directory, argv, env, inherited):
            self.assertTrue(directory.startswith(str(app / "update-staging/initial-")))
            self.assertIn("apt-get update", argv[2])
            self.assertEqual(env["SUDO_USER"], "deploy")
            self.assertNotIn("NODE_OPTIONS", env)
            self.assertEqual(runtime.check_setup_node(fd, pins), node_version)
            managed = app / "host-runtime"
            self.assertEqual(list(pins.locks), [str(managed)] if managed.exists() else [])
            self.assertTrue(Path(directory, "deploy/scripts/install-host.sh").is_file())

        run = subprocess.run

        def dispatch(argv, **options):
            if argv[5:7] == ["deployment-driver", "install-host"]:
                self.assertEqual(argv[:4], ["/usr/bin/python3", "-I", "-B", "-S"])
                self.assertEqual(argv[4], argv[7] + "/deploy/scripts/privileged-runtime.py")
                runtime.main(argv[5:])
                return subprocess.CompletedProcess(argv, 42)
            return run(argv, **options)

        def install():
            with self.assertRaises(SystemExit) as exit_code:
                runtime.main(args)
            self.assertEqual(exit_code.exception.code, 42)

        with patch.object(runtime, "bootstrap_download", side_effect=download) as fetch, \
                patch.object(runtime.subprocess, "run", side_effect=dispatch), \
                patch.object(runtime, "exec_shell", side_effect=launch) as shell:
            guard.write_text("changed")
            with self.assertRaisesRegex(ValueError, "guard differs"):
                runtime.main(args)
            self.assertFalse((app / "host-runtime").exists())
            shutil.copyfile(SCRIPTS / guard.name, guard)

            # Empty host. No pre-existing registration or managed runtime.
            install()
            shell.assert_called_once()
            self.assertFalse(Path(shell.call_args.args[2]).exists())
            self.assertTrue((app / "host-runtime/bin/node").is_file())

            # Simulate the documented preinstalled tools on a second host.
            shutil.rmtree(app)
            node, shim = self.root / "local/node", self.root / "local/corepack"
            node.unlink()
            shim.unlink()
            shutil.copyfile(binary, node)
            node.chmod(0o755)
            shim.symlink_to(entry)
            record = self.root / "libexec/latex-renderer-runtime.json"
            entry.write_text("changed")
            with self.assertRaisesRegex(ValueError, "Corepack file"):
                runtime.main(args)
            self.assertFalse(record.exists())
            entry.write_text("")
            install()
            self.assertEqual(json.loads(record.read_text())["node"]["version"], node_version)
            self.assertEqual(shell.call_count, 2)
            shell.reset_mock()

            # Invalid existing registrations must not trigger provisioning.
            record.write_text("{}")
            fetch.reset_mock()
            with self.assertRaisesRegex(ValueError, "registration"):
                runtime.main(args)
            fetch.assert_called_once()
            with artifact.open("r+b") as source:
                source.write(b"changed")
            with self.assertRaisesRegex(ValueError, "checksum"):
                runtime.main(args)
            fetch.reset_mock()
            (app / "current").symlink_to("missing")
            with self.assertRaisesRegex(ValueError, "existing host"):
                runtime.main(args)
            fetch.assert_not_called()
            shell.assert_not_called()

    def test_ci_registration_passes_the_production_guard(self):
        # Relocate the disposable host and supply a local, integrity-pinned
        # package archive instead of accessing the registry.
        import base64
        source = self.root / "checkout"
        for name in ("deploy/scripts", "deploy/systemd", "deploy/tmpfiles.d", "deploy/sudoers.d",
                     "packages/server-setup-core/src"):
            (source / name).mkdir(parents=True)
        self.write(source / "deploy/scripts/install-host.sh", "# Guarded driver body\n")
        self.write("package/package.json", json.dumps({
            "name": "corepack", "version": "0.34.6", "bin": {"corepack": "./dist/check.cjs"},
        }))
        self.write("package/dist/check.cjs", "console.log('0.34.6')")
        archive = subprocess.check_output(["tar", "-czf", "-", "-C", self.root, "package"])
        self.write("archive.tgz").write_bytes(archive)
        self.write(source / "deploy/apt/node-runtime.json", json.dumps({
            "corepack": {"version": "0.34.6", "sha512": base64.b64encode(hashlib.sha512(archive).digest()).decode()},
        }))
        binary = os.environ["FIXTURE_NODE"]
        version = subprocess.check_output([binary, "-p", "process.versions.node"], text=True).strip()
        node = self.write("local/node", mode=0o755)
        shutil.copyfile(binary, node)
        os.link(node, node.with_name("latex-renderer-ci-node" + version.split(".")[0]))
        curl = self.write("curl", f"#!/bin/sh\ncat '{self.root}/archive.tgz'\n", 0o755)
        ci = (SCRIPTS.parent / "ci/host-runtime.mjs").read_text()
        denied = self.write("denied.mjs", ci + """
for (const fn of [registerCiRuntime, provisionCiRuntime, prepareUnregisteredRuntime])
  await (await import('node:assert/strict')).rejects(fn(), /disposable GitHub-hosted/);
""")
        subprocess.run([binary, denied], check=True, env={})
        ci = ci.replace("/home/runner/work/", str(self.root) + "/").replace("process.getuid() !== 0", "false")
        self.enterContext(patch.dict(os.environ, GITHUB_ACTIONS="true", RUNNER_ENVIRONMENT="github-hosted",
                                     GITHUB_RUN_ID="123"))
        module = self.write("ci.mjs", ci.replace("/usr/local/bin/", str(node.parent) + "/")
                            .replace("/usr/local/libexec", runtime.LIBEXEC).replace("/opt/latex-renderer", runtime.APP)
                            .replace("/usr/bin/curl", str(curl)) +
                            f"\nconsole.log(await provisionCiRuntime('{source}', '{version}'));\n")
        with self.assertRaises(FileNotFoundError):
            runtime.main(["corepack-check"])
        (self.root / "archive.tgz").write_bytes(b"tampered")
        result = subprocess.run([binary, module], capture_output=True, text=True)
        self.assertIn("Unexpected Corepack archive", result.stderr)
        (self.root / "archive.tgz").write_bytes(archive)
        Path(runtime.LIBEXEC).mkdir(exist_ok=True)
        Path(runtime.LIBEXEC).chmod(0o777)
        sealed = subprocess.check_output([binary, module], text=True).strip()
        self.assertEqual(stat.S_IMODE(Path(runtime.LIBEXEC).stat().st_mode), 0o755)
        with runtime.GenerationPins() as pins:
            runtime.deployment_tree(pins, sealed).revalidate()
        launch = self.capture_launch()
        def check(_, argv, env):
            result = self.run_snapshot(argv, env)
            self.assertEqual(result.returncode, 0, result.stderr[-500:])
            self.assertEqual(result.stdout.strip(), "0.34.6")
        launch.side_effect = check
        runtime.main(["corepack-check"])
        launch.assert_called_once()
        self.write("libexec/ci-corepack/dist/check.cjs", "throw Error('modified')")
        with self.assertRaisesRegex(ValueError, "registered package"):
            runtime.main(["corepack-check"])

    def test_dispatch_requires_declared_operations_and_arguments(self):
        launch = self.capture_launch()
        data = self.write("share/data.mjs")
        script = self.write("releases/v1/deploy/scripts/extra.mjs")
        slot = self.write("updater/slots/" + "a" * 64 + "/deploy/scripts/update-manager.mjs")
        for path in (data, script, slot):
            with runtime.open_sealed(str(path)):
                for operation in ("node", "confirmed-node", "runtime-refresh", "updater-controller",
                                  "host-boot", "server-help", "corepack-check"):
                    with self.subTest(path=path, operation=operation), self.assertRaisesRegex(
                        ValueError, "supported host runtime"
                    ):
                        runtime.main([operation, str(path)])
        for args in ([], ["runtime-refresh", "--recover", "extra"], ["updater-status", "upgrade"],
                     ["host-boot", "provision", "--help"], ["host-boot", "other"]):
            with self.subTest(args=args), self.assertRaisesRegex(ValueError, "supported host runtime"):
                runtime.main(args)
        launch.assert_not_called()

    def test_setup_and_boot_require_registered_independent_node(self):
        launch = self.capture_launch()
        local = self.write("local/node", mode=0o755)
        self.write("libexec/latex-renderer-updater-slot-entry.mjs", (SCRIPTS / "updater-slot-entry.mjs").read_text())
        boot = self.write("updater/host-mutation-v1/host-mutation-boot.mjs")
        record = self.root / "libexec/latex-renderer-runtime.json"
        release = self.root / "releases/live"
        self.write(release / "deploy/scripts/image-manager.mjs")
        (self.root / "current").symlink_to(release)
        for linked in (False, True):
            if linked:
                local.unlink()
                node = self.write("independent/bin/node", mode=0o755)
                local.symlink_to("../independent/bin/node")
            else:
                node = local
            shutil.copyfile(os.environ["FIXTURE_NODE"], node)
            registration = self.register_node(node)
            digest = registration["node"]["sha256"]
            for packaged in (False, True):
                with self.subTest(linked=linked, packaged=packaged):
                    if packaged:
                        self.write("host-runtime/bin/node", mode=0o755)
                        self.package(self.root / "host-runtime")
                    record.unlink(missing_ok=True)
                    with patch.object(subprocess, "check_output") as probe:
                        for error in (FileNotFoundError, ValueError):
                            for action in (["host-boot", "provision"], ["setup-check"], ["setup", "image", str(release)]):
                                with self.assertRaisesRegex(error, "independent .*registration.*latex-renderer-runtime.json"):
                                    runtime.main(action)
                            record.write_text(json.dumps(registration | {
                                "node": registration["node"] | {"sha256": "0" * 64},
                            }))
                        probe.assert_not_called()
                        launch.assert_not_called()
                    record.write_text(json.dumps(registration))
                    record.write_text(json.dumps(registration | {
                        "node": registration["node"] | {"version": "26.99.99"},
                    }))
                    with self.assertRaisesRegex(ValueError, "latex-renderer-runtime.json.*version"):
                        runtime.main(["setup-check"])
                    record.write_text(json.dumps(registration))
                    if linked:
                        local.unlink()
                        with self.assertRaisesRegex(FileNotFoundError, "latex-renderer-runtime.json"):
                            runtime.main(["setup-check"])
                        local.symlink_to(boot)
                        with self.assertRaisesRegex(ValueError, "latex-renderer-runtime.json"):
                            runtime.main(["setup-check"])
                        local.unlink()
                        local.symlink_to(node)
                    with patch.object(sys, "stdout", io.StringIO()) as output:
                        runtime.main(["setup-check"])
                        self.assertEqual(output.getvalue(), "")
                    with runtime.GenerationPins() as pins:
                        self.assertEqual(runtime.boot_node(pins), (str(node), digest))
                    runtime.main(["host-boot", "provision"])
                    argv = launch.call_args.args[1]
                    self.assertEqual(argv[0], str(node))
                    self.assertEqual(argv[-2:], [str(boot), "provision"])
                    launch.reset_mock()
                    for options in ([], ["--recover"]):
                        runtime.main(["runtime-refresh", *options])
                    launch.assert_not_called()
                    node.chmod(0o775)
                    with self.assertRaises(ValueError):
                        runtime.main(["host-boot", "provision"])
                    node.chmod(0o755)
                    for path in (node, node.parent, local):
                        self.host.owners[str(path)] = 1000
                        with self.assertRaises(ValueError):
                            runtime.main(["host-boot", "provision"])
                        del self.host.owners[str(path)]
            shutil.rmtree(self.root / "host-runtime")

    def test_guarded_setup_wizard_imports(self):
        release = self.root / "releases/verified"
        repo = SCRIPTS.parents[1]
        for directory in ("deploy/scripts", "deploy/lan-https", "packages/server-setup-core/src",
                          "packages/auth/src", "packages/shared/src", "packages/database/src"):
            for source in (repo / directory).rglob("*"):
                if source.suffix in (".mjs", ".ts", ".js", ".json") and source.is_file():
                    self.write(release / source.relative_to(repo), source.read_text())
        # Browser bundle is read as data, never imported by Node.
        self.write(release / "packages/setup-web/dist/browser-assets/server-setup.js")
        entry = release / "deploy/scripts/n624-latex-server.mjs"
        entry.write_text(entry.read_text().replace('const root = "/opt/latex-renderer";',
                                                    f'const root = {json.dumps(str(self.root))};'))
        tree = runtime.check_code_tree(str(release), release=True)
        environment = {}
        with runtime.snapshot_option([tree], environment=environment) as preload:
            # The CUI is a static dependency. The web frontend loads on demand.
            result = subprocess.run([os.environ["FIXTURE_NODE"], *preload,
                                     "--stack-trace-limit=0", "--input-type=module", "-e", """
await import('./deploy/scripts/server-setup.mjs');
await import('./deploy/scripts/server-setup-web.mjs');
process.argv = [process.execPath, './deploy/scripts/n624-latex-server.mjs', 'setup', '--help'];
await import(process.argv[1]);
"""], cwd=release, env=environment, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr[-2000:])
            self.assertIn("Usage: n624-latex server setup", result.stdout)
            self.assertIn("server restore --help", result.stdout)
            # Model root-owned fixture ancestors while keeping the real verified
            # module snapshot and the CLI's release selection and import checks.
            result = subprocess.run([os.environ["FIXTURE_NODE"], *preload,
                                     "--stack-trace-limit=0", "--input-type=module", "-e", """
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
process.geteuid = () => 0;
const lstat = fs.lstat;
fs.lstat = async (...args) => {
  const info = await lstat(...args);
  info.uid = 0;
  info.mode &= ~0o022;
  return info;
};
syncBuiltinESMExports();
process.argv = [process.execPath, './deploy/scripts/n624-latex-server.mjs', 'restore', '--help'];
await import(process.argv[1]);
"""], cwd=release, env=environment, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr[-2000:])
            self.assertIn("server restore apply ARCHIVE --approval ID", result.stdout)

    def test_published_config_continuation_snapshots_both_trees(self):
        launch = self.capture_launch()
        node = self.updater()[0]
        shutil.copyfile(os.environ["FIXTURE_NODE"], node)
        self.selected = node
        release = self.root / "releases/verified"
        (self.root / "current").symlink_to(release)
        operations = self.write(release / "deploy/scripts/server-setup-operations.mjs", "export const verified = true;")
        self.write("server/deploy/scripts/n624-latex-server.mjs", """
import assert from 'node:assert/strict';
assert.equal(process.env.LATEX_RENDERER_GENERATION_FDS.split(',').length, 2);
const api = await import(process.env.LATEX_RENDERER_PREPARED_RELEASE + '/deploy/scripts/server-setup-operations.mjs');
assert.equal(api.verified, true);
""")
        def execute(_, argv, env):
            self.assertEqual(env["LATEX_RENDERER_PREPARED_RELEASE"], str(release))
            result = self.run_snapshot(argv, env)
            self.assertEqual(result.returncode, 0, result.stderr[-500:])
            operations.write_text("export const verified = false;")
            self.assertIn("Verified module changed", self.run_snapshot(argv, env).stderr)
        launch.side_effect = execute
        runtime.main(["setup", "apply-published", str(release)])
        launch.assert_called_once()

    def test_version_probe_inherits_selected_generation_locks(self):
        with runtime.GenerationPins() as pins:
            pins.pin(str(self.updater()[0]))
            lock, = pins.locks.values()
            probe = self.write("probe", f"""#!/bin/sh
[ -f /proc/self/fd/{lock} ] || exit 1
echo v24.20.0
""", mode=0o755)
            with probe.open() as node:
                self.assertEqual(runtime.check_setup_node(node.fileno(), pins), "24.20.0")

    def test_shell_descendant_keeps_locks_and_node_after_shell_death(self):
        import select
        node = self.updater()[0]
        shutil.copyfile(os.environ["FIXTURE_NODE"], node)
        local = self.root / "local"
        local.mkdir()
        (local / "corepack").symlink_to(self.package(node.parent.parent))
        release = self.root / "releases/verified"
        (self.root / "current").symlink_to(release)
        # The shell dies first. Its subshell must still be able to exec
        # pinned Node, which must exclude collection after that handoff.
        for operation in ("setup", "deployment-driver"):
            args = ["setup", "docker", str(release)] if operation == "setup" else [
                "deployment-driver", "install-host", str(release)]
            script = "configure-rootless-docker" if operation == "setup" else "install-host"
            self.write(release / f"deploy/scripts/{script}.sh", """
# Guarded driver body
(
  kill -KILL "$$"
  exec "$LATEX_RENDERER_DEPLOY_NODE" -e 'console.log(process.execPath);process.stdin.resume()'
)
exit 99
""")
            (local / "node").symlink_to(node)
            with subprocess.Popen(["/usr/bin/python3", "-I", "-B", "-S", __file__, "exec-setup",
                                   str(self.root), *args], stdin=subprocess.PIPE, stdout=subprocess.PIPE) as shell:
                try:
                    self.assertEqual(shell.wait(10), -signal.SIGKILL)
                    self.assertTrue(select.select([shell.stdout], [], [], 10)[0])
                    self.assertEqual(shell.stdout.readline().decode().strip(), str(node))
                    for root in (release, node.parent.parent):
                        lock = self.root / "generation-locks" / (hashlib.sha256(os.fsencode(root)).hexdigest() + ".lock")
                        with lock.open() as collector, self.assertRaises(BlockingIOError):
                            fcntl.flock(collector, fcntl.LOCK_EX | fcntl.LOCK_NB)
                finally:
                    shell.stdin.close()
                    shell.kill()
                self.assertTrue(select.select([shell.stdout], [], [], 5)[0])
                self.assertEqual(shell.stdout.read(), b"")

    def test_setup_executes_on_verified_fd_with_live_generation_pins(self):
        release = self.root / "releases/verified"
        scripts = release / "deploy/scripts"
        (self.root / "current").symlink_to(release)
        node = self.updater()[0]
        base = node.parent.parent
        shutil.copyfile(os.environ["FIXTURE_NODE"], node)
        local = self.root / "local"
        local.mkdir()
        (local / "node").symlink_to(node)
        (local / "corepack").symlink_to(self.package(base))
        check = f"""
import {{execFileSync}} from 'node:child_process';
import assert from 'node:assert/strict';
import {{readlinkSync}} from 'node:fs';
assert.equal(process.execPath, '{node}');
assert.equal(process.cwd(), '{release}');
assert.equal(process.env.NODE_OPTIONS, undefined);
const locks = process.env.LATEX_RENDERER_GENERATION_FDS.split(',');
assert.equal(locks.length, 2);
for (const fd of locks)
  assert.throws(() => execFileSync('/usr/bin/flock', ['-n', readlinkSync('/proc/self/fd/' + fd), '/usr/bin/true']),
    {{status: 1}});
// Setup records who ran sudo. Other commands do not receive the variable.
assert.equal(process.env.SUDO_UID, /server(-setup)?\\.mjs$/.test(process.argv[1]) ? '1000' : undefined);
assert.equal(process.env.LC_MESSAGES, undefined);
assert.equal(process.env.N624_SETUP_LOCALE,
  ['setup', 'restore', 'config', 'auth', '--cui'].includes(process.argv[2]) ? 'ja_JP.UTF-8' : undefined);
console.log(JSON.stringify(process.argv.slice(1)));
"""
        for name in ("n624-latex-server", "server-setup-prepare", "image-manager", "server-setup", "prepare-renderer-output"):
            self.write(scripts / (name + ".mjs"), check)
        caller = self.root / "caller"
        caller.mkdir()
        # A fixture-only shim changes the alias after the version probe.
        # The real execve must still consume the very same descriptor.
        for operation, args, script, flags in (
            ("server", ["setup", "--plan"], "n624-latex-server", ["setup", "--plan"]),
            ("server", ["restore", "recover"], "n624-latex-server", ["restore", "recover"]),
            ("server", ["config", "preview", "--file", "current/../patch.json", "--set", "X=a.json",
                        "--tls-key-file=/keys/../key.pem", "--secrets-file=secrets", "--file", "-", "--file"], "n624-latex-server",
             ["config", "preview", "--file", f"{caller}/current/../patch.json", "--set", "X=a.json",
              "--tls-key-file=/keys/../key.pem", f"--secrets-file={caller}/secrets",
              "--file", f"{caller}/-", "--file"]),
            ("server", ["config", "get", "--", "--file", "a"], "n624-latex-server",
             ["config", "get", "--", "--file", "a"]),
            ("server", ["auth", "prepare-owner", "--help"], "n624-latex-server",
             ["auth", "prepare-owner", "--help"]),
            ("server", ["auth", "oidc", "status"], "n624-latex-server",
             ["auth", "oidc", "status"]),
            ("server", ["auth", "oidc", "confirm", "--owner-id", "user_" + "1" * 32],
             "n624-latex-server", ["auth", "oidc", "confirm", "--owner-id", "user_" + "1" * 32]),
            ("server", ["auth", "oidc", "discard"], "n624-latex-server",
             ["auth", "oidc", "discard"]),
            ("prepare", [], "server-setup-prepare", []),
            ("wizard", ["--web", "--initial"], "server-setup", ["--web", "--initial"]),
            ("wizard", ["--cui", "--existing"], "server-setup", ["--cui", "--existing"]),
            ("existing", ["--inspect"], "server-setup", ["--existing-operation", "--inspect"]),
            ("image", [], "image-manager", ["--prepare-initial-runtime"]),
            ("image", ["sha256:" + "b"*64], "image-manager", ["--prepare-initial-runtime", "sha256:" + "b"*64]),
            ("output", [], "prepare-renderer-output", ["--install-tools"]),
        ):
            with self.subTest(operation=operation):
                request = ["setup-server"] if operation == "server" else ["setup", operation, str(release)]
                result = subprocess.run(["/usr/bin/python3", "-I", "-B", "-S", __file__, "exec-setup",
                                         str(self.root), *request, *args], env={"NODE_OPTIONS": "--invalid", "SUDO_UID": "1000",
                                                                                "N624_SETUP_LOCALE": "ja_JP.UTF-8", "LC_MESSAGES": "C"},
                                        cwd=caller, capture_output=True, text=True, timeout=10)
                self.assertEqual(result.returncode, 0, result.stderr[-1000:])
                self.assertEqual(json.loads(result.stdout), [str(scripts / (script + ".mjs")), *flags])
                (local / "node").symlink_to(node)
        # The guard execs the shell with the probed executable and both locks.
        shell = f"""
set -eu
for lock in '{self.root}'/generation-locks/*.lock; do
  if /usr/bin/flock -n "$lock" /usr/bin/true; then exit 1; fi
done
[ ! -e '{local}/node' ]
[ "$LATEX_RENDERER_DEPLOY_NODE" = /proc/self/fd/3 ]
[ -f /proc/self/fd/4 ] && [ -f /proc/self/fd/5 ] || exit 1
"$LATEX_RENDERER_DEPLOY_NODE" -p 'process.execPath'
"""
        self.write(scripts / "configure-rootless-docker.sh", shell)
        self.write(scripts / "restore-managed-runtime.sh", """
printf '%s\\n' "$@"
[ "$IMAGE_MANAGER_REPO_ROOT" = "$PWD" ] && [ "$LATEX_RENDERER_RESTORE_LOCK_HELD" = 1 ] || exit 1
""" + shell)
        for request in (["docker", str(release)], ["restore", str(release), "--cold"],
                        ["restore", str(release), "--cold", "--defer-rebuild"]):
            result = subprocess.run(["/usr/bin/python3", "-I", "-B", "-S", __file__, "exec-setup",
                                     str(self.root), "setup", *request], env={"NODE_OPTIONS": "--invalid"},
                                    capture_output=True, text=True, timeout=10)
            self.assertEqual(result.returncode, 0, result.stderr)
            expected = ["--deployment-node", "/proc/self/fd/3", *request[2:]] if request[0] == "restore" else []
            self.assertEqual(result.stdout.splitlines(), [*expected, str(node)])
            (local / "node").symlink_to(node)
        with self.assertRaisesRegex(ValueError, "release changed"):
            runtime.main(["setup", "image", str(release) + "-other"])
        with self.assertRaisesRegex(ValueError, "Unsupported setup"):
            runtime.main(["setup", "image", str(release), "--eval"])
        for flags in (["--defer-rebuild"], ["--cold", "--override-security-update"],
                      ["--cold", "--defer-rebuild", "--reconcile-legacy"]):
            with self.assertRaisesRegex(ValueError, "Unsupported setup"):
                runtime.main(["setup", "restore", str(release), *flags])
        for lock in (self.root / "generation-locks").glob("*.lock"):
            subprocess.run(["/usr/bin/flock", "-n", str(lock), "/usr/bin/true"], check=True)

    def test_managed_selectors_are_required_when_present_with_independent_node(self):
        self.write("local/node", mode=0o755)
        self.write("host-runtime/bin/node", mode=0o755)
        for name in ("confirmed", "active"):
            selector = self.root / "host-runtime" / name
            for target in ("invalid", "node-24.20.0-corepack-0.34.6"):
                selector.symlink_to(target)
                for refresh in (False, True):
                    with self.assertRaises((OSError, ValueError)):
                        runtime.main(["runtime-refresh"] if refresh else ["host-boot", "provision"])
                selector.unlink()

    def test_refresh_absent_application_or_runtime_and_invalid_layout(self):
        launch = self.capture_launch()
        wrapper = (SCRIPTS / "refresh-host-runtime.sh").read_text()
        for app in (self.root / "absent", self.root):
            with patch.object(runtime, "APP", str(app)):
                runtime.main(["runtime-refresh"])
            result = subprocess.run(["/bin/sh", "-c", wrapper.replace("/opt/latex-renderer", str(app))
                                     .replace("/usr/local/libexec", str(self.root / "absent"))])
            self.assertEqual(result.returncode, 0)
        invalid = self.write("host-runtime")
        with self.assertRaises(ValueError):
            runtime.main(["runtime-refresh"])
        invalid.unlink()
        invalid.symlink_to("missing")
        with self.assertRaises(ValueError):
            runtime.main(["runtime-refresh", "--recover"])
        launch.assert_not_called()

    def test_bootstrap_requires_completed_preflight_and_both_admission_locks(self):
        launch = self.capture_launch()
        active, _, _ = self.updater()
        confirmed = self.write("host-runtime/bin/node", mode=0o755)
        (self.root / "host-runtime/confirmed").symlink_to(".")
        self.enterContext(patch.object(self.host, "geteuid", return_value=0))
        policy = self.root / "updater/host-mutation-v1"
        self.write("releases/old/.latex-renderer-release.json", '{"version":"1.7.4"}')
        (self.root / "current").symlink_to("releases/old")
        self.write("libexec/privileged-runtime.py", mode=0o755)
        entry = self.write("server/deploy/scripts/upgrade-updater.mjs")
        self.write("server/deploy/scripts/updater-slot-entry.mjs")
        for marker in ("ready", "host-tools-v1-ready"):
            self.write(policy / marker, "1\n")
        args = ["updater-bootstrap", "upgrade", "1.7.9"]
        for phase in (None, "notify", "complete"):
            if phase:
                self.write(policy / "preflight.json", json.dumps({"policyVersion": 1, "phase": phase}), 0o600)
            if phase == "complete":
                self.write(policy / "completing")
            with self.assertRaisesRegex(ValueError, "update-preflight"):
                runtime.main(args)
        (policy / "completing").unlink()
        for name in ("mutation.lock", "update-staging/update-helper.lock"):
            with (self.root / name).open() as held:
                fcntl.flock(held, fcntl.LOCK_EX)
                with self.assertRaises(runtime.GenerationBusy):
                    runtime.main(args)
        launch.assert_not_called()
        for command in (args, ["updater-bootstrap", "recover"]):
            runtime.main(command)
            _, argv, env = launch.call_args.args
            self.assertEqual(argv[0], str(active if command == args else confirmed))
            self.assertEqual(argv[-len(command):], [str(entry), *command[1:]])
            self.assertEqual(len(env["LATEX_RENDERER_ADMISSION_FDS"].split(",")), 2)

    def test_dispatch_uses_selected_release_and_installed_entries(self):
        launch = self.capture_launch()
        active, bootstrap, controller = self.updater()
        confirmed = self.write("host-runtime/bin/node", mode=0o755)
        (self.root / "host-runtime/confirmed").symlink_to(".")
        self.compatible_release(self.root / "releases/v1")
        release = self.root / "releases/v1/deploy/scripts/refresh-host-runtime.mjs"
        (self.root / "current").symlink_to("releases/v1")
        self.write("libexec/latex-renderer-updater-slot-entry.mjs", (SCRIPTS / "updater-slot-entry.mjs").read_text())
        boot = self.write("updater/host-mutation-v1/host-mutation-boot.mjs")
        server = self.write("server/deploy/scripts/n624-latex-server.mjs")
        bundled = self.write("runtime/bin/node", mode=0o755)
        for args, node, script, options in (
            (["runtime-refresh"], confirmed, release, []),
            (["runtime-refresh", "--recover"], confirmed, release, ["--recover"]),
            (["host-boot", "provision"], confirmed, boot, ["provision"]),
            (["server-help"], bundled, server, ["setup", "--help"]),
            (["updater-recover"], confirmed, bootstrap / "updater-bootstrap.mjs", ["recover"]),
            (["updater-status"], active, bootstrap / "updater-bootstrap.mjs", ["status"]),
            (["updater-controller"], active, controller, ["controller"]),
        ):
            with self.subTest(args=args):
                runtime.main(args)
                argv = launch.call_args.args[1]
                self.assertEqual(argv[0], str(node))
                self.assertEqual(argv[-1-len(options):], [str(script), *options])
                launch.reset_mock()
        self.write(bootstrap / "updater-slots.mjs", "changed")
        with self.assertRaisesRegex(ValueError, "bootstrap-v1"):
            runtime.main(["updater-controller"])
        self.write(release.parent / "dependency.mjs", mode=0o664)
        with self.assertRaisesRegex(ValueError, "sealed root-owned"):
            runtime.main(["runtime-refresh"])
        launch.assert_not_called()

    def test_controller_startup_contract_is_operation_specific(self):
        launch = self.capture_launch()
        self.updater()
        with patch.dict(os.environ, NODE_OPTIONS="--inspect", GH_TOKEN="secret",
                        UPDATE_MANAGER_STATE_ROOT="/untrusted", UPDATE_CURRENT_LINK="/untrusted",
                        RENDERER_RUNTIME_MODE="compact", WORKER_IDLE_ENABLED="true"):
            runtime.main(["updater-controller"])
            env = launch.call_args.args[2]
            self.assertEqual(env["UPDATE_MANAGER_TOKEN_FILE"], self.token)
            self.assertEqual(env["UPDATE_DEPLOY_USER"], "deploy")
            self.assertEqual(env["UPDATE_MANAGER_STATE_ROOT"], "/var/lib/latex-renderer/update-manager")
            self.assertEqual(env["RENDERER_RUNTIME_MODE"], "compact")
            self.assertEqual(env["WORKER_IDLE_ENABLED"], "true")
            self.assertNotIn("UPDATE_CURRENT_LINK", env)
            self.assertNotIn("NODE_OPTIONS", env)
            self.assertNotIn("GH_TOKEN", env)
            runtime.main(["updater-status"])
            self.assertEqual({k:v for k,v in launch.call_args.args[2].items() if not k.startswith("LATEX_RENDERER_")}, runtime.service_environment())
        launch.reset_mock()
        for values in ({"UPDATE_MANAGER_TOKEN_FILE": "/etc/latex-renderer/secrets/update-manager-token"},
                       {"RENDERER_RUNTIME_MODE": "other"}, {"CREDENTIALS_DIRECTORY": "/untrusted"}, {"UPDATE_DEPLOY_USER": "root"},
                       {"UPDATE_DEPLOY_USER": "latex-renderer-update"}, {"UPDATE_DEPLOY_USER": "-x"}):
            with self.subTest(values=values), patch.dict(os.environ, **values), self.assertRaises(ValueError):
                runtime.main(["updater-controller"])
        launch.assert_not_called()

    def test_controller_retains_only_the_signing_requirement(self):
        launch = self.capture_launch()
        self.updater()
        old = predecessor("update-manager.mjs")
        node = os.environ["FIXTURE_NODE"]
        expressions = [re.search(r"requiresMcpbSigner:\s*([^,]+),", source)[1]
                       for source in (old, (SCRIPTS / "update-manager.mjs").read_text())]
        for settings in ({}, {"MCPB_SIGNING_CERT_FILE": "/private/cert"},
                         {"MCPB_SIGNING_KEY_FILE": "/private/key"},
                         {"MCPB_SIGNING_CERT_FILE": "", "MCPB_SIGNING_KEY_FILE": "private key contents"}):
            with self.subTest(settings=settings), patch.dict(
                os.environ, clear=True, UPDATE_DEPLOY_USER="deploy", UPDATE_MANAGER_TOKEN_FILE=self.token,
                UPDATE_REQUIRE_MCPB_SIGNER="1", MCPB_SIGNING_KEY="secret", **settings
            ):
                runtime.main(["updater-controller"])
                env = launch.call_args.args[2]
                self.assertEqual(env.get("UPDATE_REQUIRE_MCPB_SIGNER"), "1" if settings else None)
                self.assertEqual({k: v for k, v in env.items() if k.startswith("MCPB_")},
                                 {"MCPB_SIGNING_CERT_FILE": ""} if settings else {})
                self.assertNotRegex(str(env), r"private|secret")
                result = subprocess.check_output([
                    node, "-p",
                    "JSON.stringify([" + ",".join(expressions) + "])",
                ], env=env, text=True)
                self.assertEqual(json.loads(result), [bool(settings)] * 2)

    def test_bootstrap_replacement_after_hashing_blocks_both_entries(self):
        launch = self.capture_launch()
        _, bootstrap, _ = self.updater()
        verify = runtime.check_code_tree
        for operation, name in (("updater-status", "updater-bootstrap.mjs"),
                                ("updater-controller", "updater-slots.mjs")):
            target = bootstrap / name
            replacement = self.write("replacement", target.read_text())

            def replace_after_hash(*args):
                tree = verify(*args)
                if replacement.exists():
                    replacement.replace(target)
                return tree

            with self.subTest(name=name), patch.object(runtime, "check_code_tree", side_effect=replace_after_hash):
                with self.assertRaisesRegex(ValueError, "changed"):
                    runtime.main([operation])
            self.assertFalse(replacement.exists())
        launch.assert_not_called()

    def test_controller_uses_verified_bootstrap_bytes_after_startup(self):
        launch = self.capture_launch()
        _, bootstrap, controller = self.updater()
        slots = bootstrap / "updater-slots.mjs"
        controller.write_text(f"""
export function installDispatch() {{}}
import {{ writeFileSync }} from 'node:fs';
writeFileSync({json.dumps(str(slots))}, 'throw new Error("replacement")');
const {{ UpdaterSlots }} = await import({json.dumps(str(slots))});
console.log(UpdaterSlots.name, process.env.UPDATE_MANAGER_TOKEN_FILE, process.env.UPDATE_DEPLOY_USER);
""")

        def check_snapshot(_, argv, env):
            result = self.run_snapshot(argv, env)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(result.stdout.strip(), f"UpdaterSlots {self.token} deploy")
            replacement = self.write("replacement", (SCRIPTS / slots.name).read_text())
            replacement.replace(slots)
            result = self.run_snapshot(argv, env)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("identity changed before startup", result.stderr)

        launch.side_effect = check_snapshot
        runtime.main(["updater-controller"])
        launch.assert_called_once()


class HelperAdmission(RuntimeFixture):
    def setUp(self):
        super().setUp()
        self.updater()
        self.mutation = Path(runtime.MUTATION_PATH)
        self.serial = self.root / "update-staging/update-helper.lock"
        self.enterContext(patch.object(runtime, "BOOT_SETTINGS", str(self.root / "settings")))
        self.request = self.enterContext(patch.object(runtime, "_helper_input"))
        saved = os.dup(0)
        self.addCleanup(os.close, saved)
        self.addCleanup(os.dup2, saved, 0)
        self.dispatch = self.enterContext(patch.object(runtime, "dispatch"))
        self.clock = self.enterContext(patch.object(runtime, "time"))
        self.elapsed = 0
        self.clock.monotonic.side_effect = lambda: self.elapsed
        self.clock.sleep.side_effect = self.advance

    def advance(self, seconds):
        self.elapsed += seconds

    def run_helper(self, verb, balance=None):
        request = {"verb": verb}
        if verb.endswith("-locked"):
            request["lockProtocol"] = 2
        if balance is not None:
            request["lockWaitMs"] = balance
        self.request.return_value = json.dumps(request).encode() + b"\n"
        runtime.cli(["updater-helper"])

    def test_short_gc_then_single_dispatch(self):
        for verb, duration in (("apply-locked", 55), ("rollback-locked", 5), ("schedule-manager-restart", 55)):
            with self.subTest(verb=verb), self.mutation.open() as held:
                self.elapsed = 0
                self.dispatch.reset_mock()
                fcntl.flock(held, fcntl.LOCK_EX)

                def release(seconds):
                    self.advance(seconds)
                    if self.elapsed == duration:
                        fcntl.flock(held, fcntl.LOCK_UN)

                self.clock.sleep.side_effect = release
                self.run_helper(verb)
                self.assertEqual(self.elapsed, duration)
                self.dispatch.assert_called_once()
                self.assertEqual(os.read(0, 32769), self.request.return_value)

    def test_both_locks_share_one_deadline(self):
        for verb, balance, limit in (("apply-locked", None, 60), ("apply-locked", 45000, 45),
                                     ("rollback-locked", 1250, 1.25), ("apply-locked", 0, 0),
                                     ("apply-locked", 60001, 0), ("apply-locked", True, 0),
                                     ("schedule-manager-restart", None, 60), ("check-policy-recovery", None, 0)):
            with (self.subTest(verb=verb, balance=balance), self.mutation.open() as first, self.serial.open() as second,
                  patch.object(sys, "stderr", io.StringIO()) as errors, self.assertRaises(SystemExit) as exit):
                self.elapsed = 0
                fcntl.flock(first, fcntl.LOCK_EX)
                fcntl.flock(second, fcntl.LOCK_EX)

                def switch(seconds):
                    self.advance(seconds)
                    if self.elapsed == 5:
                        fcntl.flock(first, fcntl.LOCK_UN)
                    if self.elapsed > 5:
                        # No mutation descriptor is retained during backoff.
                        with self.mutation.open() as probe:
                            fcntl.flock(probe, fcntl.LOCK_EX | fcntl.LOCK_NB)

                self.clock.sleep.side_effect = switch
                self.run_helper(verb, balance)
            self.assertEqual(exit.exception.code, 75)
            self.assertEqual(errors.getvalue().strip(), "Host operation in progress.")
            self.assertEqual(self.elapsed, limit)
            self.dispatch.assert_not_called()

    def test_restore_and_post_dispatch_busy_are_final(self):
        self.dispatch.side_effect = runtime._HostLockBusy("Host operation in progress.")
        with patch.object(sys, "stderr", io.StringIO()), self.assertRaises(SystemExit) as exit:
            self.run_helper("apply-locked")
        self.assertEqual(exit.exception.code, 75)
        self.write("restore-state/pending.json")
        with patch.object(sys, "stderr", io.StringIO()) as errors, self.assertRaises(SystemExit) as exit:
            self.run_helper("schedule-manager-restart")
        self.assertEqual(exit.exception.code, 75)
        self.assertIn("Finish backup restore", errors.getvalue())
        self.dispatch.assert_called_once()
        self.clock.sleep.assert_not_called()


class SlotProcess(RuntimeFixture):
    def test_activation_backs_off_between_busy_attempts(self):
        attempts = [subprocess.CompletedProcess([], code) for code in [os.EX_TEMPFAIL] * 6 + [0]]
        with (patch.object(runtime.subprocess, "run", side_effect=attempts),
              patch.object(runtime.time, "sleep") as sleep):
            runtime.activation()
        self.assertEqual([call.args[0] for call in sleep.call_args_list], [3, 6, 12, 24, 30, 30])

    def test_chunked_activation_preparation(self):
        request = b'{"verb":"prepare-host-mutation"}\n'
        saved = os.dup(0)
        reader, writer = os.pipe()
        chunks = []

        def read_chunk(fd, size):
            part = os.read(fd, size)
            chunks.append(part)
            if len(chunks) == 1:
                os.write(writer, request[8:])
            return part

        try:
            os.dup2(reader, 0)
            os.write(writer, request[:8])
            with patch.object(runtime.os, "read", side_effect=read_chunk), \
                    patch.object(runtime, "updater_state", return_value={"pending": True}), \
                    patch.object(runtime, "bootstrap_owns_mutation", return_value=True):
                self.assertTrue(runtime.activation_preparation(42))
                self.assertEqual(chunks, [request[:8], request[8:]])
                self.assertEqual(os.read(0, 1024), request)
        finally:
            os.dup2(saved, 0)
            os.close(saved)
            os.close(reader)
            os.close(writer)

    def test_resume_checks_retained_directory_after_admission(self):
        entry = self.write("bootstrap-recovery/privileged-runtime.py")
        saved = os.open(".", os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.chdir(entry.parent)

            def replace(*_):
                entry.parent.rename(self.root / "previous")
                self.write("bootstrap-recovery/privileged-runtime.py")
                return ()

            with (patch.object(runtime, "__file__", str(entry)),
                  patch.object(runtime, "admission_locks", side_effect=[runtime.GenerationBusy(), ()]),
                  patch.object(runtime.time, "sleep", side_effect=replace),
                  patch.object(runtime, "dispatch") as dispatch):
                runtime.main(["bootstrap-resume"])
                dispatch.assert_not_called()
                os.chdir(entry.parent)
                with patch.object(runtime, "admission_locks", return_value=()):
                    runtime.main(["bootstrap-resume"])
                dispatch.assert_called_once()
        finally:
            os.fchdir(saved)
            os.close(saved)

    def test_restore_blocks_other_work_until_the_last_unit_starts(self):
        self.updater()
        journal = self.write("restore-state/pending.json", mode=0o600)
        commands = [["updater-helper"], ["updater-activation-step"], ["recovery-point", "create"],
                    ["backup", "request"], ["backup", "--create-only"], ["backup", "verify-latest"],
                    ["update-preflight"], ["setup", "agent", "release", "--retire-key"]]
        with patch.object(runtime, "dispatch") as dispatch:
            for name in ("pending.json", "resume.json"):
                if name != journal.name:
                    journal = journal.rename(journal.with_name(name))
                for command in commands:
                    with self.subTest(journal=name, command=command), self.assertRaisesRegex(
                            runtime.GenerationBusy, "sudo n624-latex server restore recover"):
                        runtime.main(command)
                dispatch.assert_not_called()
                for command in (["setup-server", "restore", "recover"], ["setup-server", "setup", "--cui"]):
                    runtime.main(command)
                    self.assertEqual(dispatch.call_args.args[0], command)
                dispatch.reset_mock()
            journal.rename(journal.with_name("last.json"))
            for command in commands:
                runtime.main(command)
            self.assertEqual(dispatch.call_count, len(commands))

    def test_installed_admission_precedes_every_generation(self):
        self.updater()
        helper = self.root / "update-staging/update-helper.lock"
        mutation = Path(runtime.MUTATION_PATH)
        commands = [["updater-helper"], ["recovery-point", "status"], ["recovery-point", "create"],
                    ["recovery-point", "acknowledge", "rp-1234567890123-abcdefabcdef"], ["recovery-point", "gc"]]
        for args in commands + [["updater-activation-step"], ["updater-activate"], ["updater-resume"]]:
            for path in ((mutation, helper) if args in commands else (mutation,)):
                with self.subTest(command=args, held=path), path.open() as held, patch.object(runtime, "GenerationPins") as pins:
                    fcntl.flock(held, fcntl.LOCK_EX)
                    if args[-1] == "gc":
                        runtime.main(args)
                    else:
                        with self.assertRaises(runtime.GenerationBusy):
                            runtime.main(args)
                    pins.assert_not_called()
            def contend(*_):
                for path in ((mutation, helper) if args in commands else (mutation,)):
                    with path.open() as attempt, self.assertRaises(BlockingIOError):
                        fcntl.flock(attempt, fcntl.LOCK_EX | fcntl.LOCK_NB)
                raise runtime.GenerationBusy("generation")

            with patch.object(runtime, "launch_updater", side_effect=contend), self.assertRaisesRegex(runtime.GenerationBusy, "generation"):
                runtime.main(args)
            for path in (mutation, helper):
                with path.open() as attempt:
                    fcntl.flock(attempt, fcntl.LOCK_EX | fcntl.LOCK_NB)

    def test_backup_and_refresh_use_checked_tools_and_service_credentials(self):
        launch = self.capture_launch()
        _, release, _ = self.boot_fixture()
        tools = str(self.root / "legacy-tools" / ("a" * 64))
        self.write(Path(tools) / "node", mode=0o755)
        for script, uid, groups in (("backup", 1236, [1236]), ("run-update-refresh", 1234, [])):
            self.write(release / "deploy/scripts" / (script + ".mjs"))
            with (patch.dict(os.environ, LATEX_RENDERER_TOOL_GENERATION=tools, UPDATE_REFRESH_POLL_MS="1500",
                             INVOCATION_ID="b" * 32, SERVICE_RESULT="exit-code"),
                  patch.object(runtime.pwd, "getpwnam") as user, patch.object(runtime.grp, "getgrnam") as group,
                  patch.object(self.host, "setuid") as setuid, patch.object(self.host, "setgid") as setgid,
                  patch.object(self.host, "setgroups") as setgroups, runtime.GenerationPins() as pins):
                user.return_value.pw_uid = uid
                group.side_effect = lambda name: grp.struct_group((name, "", 1236 if name.endswith("-backup") else 1234, []))
                with self.assertRaisesRegex(ValueError, "checked service"):
                    runtime.launch_account_command(pins, script)
                pins.pin(tools)
                runtime.launch_account_command(pins, script)
                setgroups.assert_called_once_with(groups)
                setgid.assert_called_once_with(1234)
                setuid.assert_called_once_with(uid)
                user.assert_called_once_with("latex-renderer-backup" if groups else "latex-renderer")
                _, args, env = launch.call_args.args
                self.assertEqual(args[0], tools + "/node")
                self.assertEqual("--create-only" in args, bool(groups))
                self.assertEqual(env.get("INVOCATION_ID"), "b" * 32 if groups else None)
                self.assertNotIn("SERVICE_RESULT", env)
                if not groups:
                    self.assertEqual(env["UPDATE_REFRESH_POLL_MS"], "1500")
                self.assertIn(str(release), pins.locks)
                self.assertGreaterEqual(len(env["LATEX_RENDERER_GENERATION_FDS"].split(",")), 2)
                if groups:
                    os.environ["INVOCATION_ID"] += "\n"
                    runtime.launch_account_command(pins, script)
                    self.assertNotIn("INVOCATION_ID", launch.call_args.args[2])

    def test_backup_request_uses_utc_through_installed_dispatch(self):
        archive = self.write("archives/latex-renderer-2025-01-01T00-00-00.000Z.tar.age", "complete")
        # Only replace the final systemctl call, before dispatch captures it.
        subprocess.run([os.environ["FIXTURE_NODE"], "--input-type=module", "-e", r"""
import cp from 'node:child_process';
import * as fs from 'node:fs/promises';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';
import { installDispatch } from './deploy/scripts/updater-slot-entry.mjs';
const archive = process.argv[1], directory = dirname(archive);
assert.equal(process.env.LC_ALL, 'ja_JP.UTF-8');
assert.equal(new Date('2025-01-01').getTimezoneOffset(), -540);
const calls = [];
const backup = 'latex-renderer-backup.service', verify = 'latex-renderer-backup-verify.service';
cp.execFileSync = (file, args, { env }) => {
  const unit = args.at(-1);
  calls.push([file, unit, env.LC_ALL, env.TZ]);
  if (unit === backup) return 'ActiveState=inactive\nResult=success\nOnSuccess=' + verify + '\n';
  if (unit === verify) return 'LoadState=loaded\nActiveState=failed\nResult=exit-code\n' +
    'InactiveExitTimestamp=Fri 2099-01-02 00:00:01.000001 UTC\n';
  return 'LoadState=loaded\nUnitFileState=enabled\nActiveState=active\n' +
    'NextElapseUSecRealtime=Fri 2099-01-02 02:15:00 UTC\n';
};
await installDispatch('backup', '/opt/latex-renderer', '/usr/local/libexec', new Map());
const { handleBackupRequest } = await import('./deploy/scripts/backup-control.mjs');
const status = await handleBackupRequest('status\n', {
  directory, receiptPath: join(directory, 'latest.json'), coordinationDirectory: directory,
  fs: {...fs, lstat: path => fs.lstat(path === '/etc/latex-renderer/secrets/backup-age-identity' ? archive : path)},
});
assert.deepEqual(calls, [backup, verify, 'latex-renderer-backup.timer'].map(
  unit => ['/usr/bin/systemctl', unit, 'C', 'UTC']));
assert.equal(status.verificationOutcome, 'failed');
assert.equal(status.nextBackupAt, '2099-01-02T02:15:00.000Z');
""", str(archive), "request"], env=dict(os.environ, TZ="Asia/Tokyo", LC_ALL="ja_JP.UTF-8"),
                       check=True, timeout=15)

    def test_dispatch_systemctl_and_mount_contracts(self):
        result = subprocess.run([os.environ["FIXTURE_NODE"], "--input-type=module", "-e", """
import cp from 'node:child_process';
import assert from 'node:assert/strict';
import {installDispatch} from './deploy/scripts/updater-slot-entry.mjs';
cp.execFileSync = (file, args) => args;
await installDispatch(process.argv[1], '/opt/latex-renderer', '/usr/local/libexec', new Map());
const ctl = (...args) => cp.execFileSync('/usr/bin/systemctl', args);
const timer = 'latex-renderer-backup.timer';
const properties = '--property=LoadState,UnitFileState,ActiveState,NextElapseUSecRealtime';
const query = ['show', properties, timer];
if (process.argv[1] === 'backup' && process.argv[2] === 'request') {
  assert.deepEqual(ctl(...query), query);
  assert.throws(() => cp.execFileSync('systemctl', query), /supported host/);
  assert.throws(() => cp.execFileSync('/bin/systemctl', query), /supported host/);
  for (const args of [
    ['show', timer, properties],
    ['show', '--property=ActiveState,UnitFileState,LoadState,NextElapseUSecRealtime', timer],
    ['show', '--property=NextElapseUSecRealtime', timer],
    ['show', properties + ',Result', timer],
    ['show', '--no-pager', properties, timer],
    [...query, '--value'],
    [...query, 'latex-renderer-cleanup.timer'],
    ['show', properties, 'latex-renderer-backup-verify.timer'],
    ['show', properties, 'latex-renderer-cleanup.timer'],
    ['show', properties, 'latex-renderer-backup.service'],
    ['show', '--property=ActiveState,Result', timer],
    ['list-jobs'],
    ['list-jobs', '--no-legend', '--plain', 'latex-renderer-backup.service',
      'latex-renderer-backup-verify.service', 'latex-renderer-cleanup.service'],
    ['list-jobs', timer],
    ['--no-block', 'start', timer],
    ['start', timer], ['stop', timer], ['restart', timer], ['enable', timer], ['disable', timer],
  ]) assert.throws(() => ctl(...args), /supported host/, args.join(' '));
} else {
  assert.throws(() => ctl(...query), /supported host/);
}
const mount = (...args) => cp.execFileSync('/usr/bin/mount', ['--bind','--no-canonicalize',...args]);
const lock = '/run/latex-renderer-mutation/mutation.lock', compat = '/run/latex-renderer/mutation.lock';
assert.throws(() => mount(lock, '/other'), /supported host/);
assert.throws(() => mount('/other', compat), /supported host/);
assert.throws(() => ctl('start', '--now', 'latex-renderer-update-manager.service'), /supported host/);
assert.throws(() => ctl('stop', 'latex-renderer-api.service'), /supported host/);
if (process.argv[1] === 'install') {
  mount(lock, compat);
  mount(compat, lock);
  ctl('daemon-reload');
  assert.throws(() => ctl('start','latex-renderer-update-manager.service'), /supported host/);
} else if (process.argv[1] === 'prepare') {
  assert.throws(() => mount(lock,compat), /supported host/);
  assert.throws(() => ctl('daemon-reload'), /supported host/);
  ctl('enable','latex-renderer-update-manager.service');
  ctl('disable','--now','latex-renderer-update-manager.socket');
} else {
  for (const query of [
    ['show','--property=ActiveState,Result,InvocationID,OnSuccess','latex-renderer-backup.service'],
    ['show','--timestamp=us','--property=ActiveState,Result,InvocationID,InactiveExitTimestamp,LoadState','latex-renderer-backup-verify.service'],
  ]) {
    if (process.argv[2] === 'request') assert.deepEqual(ctl(...query), query);
    else assert.throws(() => ctl(...query), /supported host/);
    assert.throws(() => ctl(...query.slice(0,-1), 'latex-renderer-api.service'), /supported host/);
    assert.throws(() => ctl(...query,'--all'), /supported host/);
    if (query[1] === '--timestamp=us') {
      assert.throws(() => ctl(query[0],query[2],query[1],query[3]), /supported host/);
      assert.throws(() => ctl(query[0],query[1],query[2].replace('InactiveExit','InactiveEnter'),query[3]), /supported host/);
    }
  }
  for (const service of ['latex-renderer-backup.service', 'latex-renderer-backup-verify.service']) {
    for (const args of [
      ['--no-block', 'start', service],
      ['show', '--property=ActiveState,Result', service],
      ['show', '--property=ActiveState,Result,InvocationID', service],
    ]) {
      if (process.argv[2] === 'request') assert.deepEqual(ctl(...args), args);
      else assert.throws(() => ctl(...args), /supported host/);
    }
  }
  assert.throws(() => ctl('start', 'latex-renderer-backup.service'), /supported host/);
}
""", "install"], check=True)
        subprocess.run([*result.args, "request"], check=True)
        subprocess.run([*result.args[:-1], "prepare"], check=True)
        for verb in ("request", "verify-latest", "--retention-only", "--create-only"):
            subprocess.run([*result.args[:-1], "backup", verb], check=True)

    def test_controller_drops_privileges_after_opening_private_locks(self):
        self.enterContext(patch.object(runtime.GenerationPins, "consume"))
        self.enterContext(patch.object(self.host, "fchdir"))
        self.enterContext(patch.object(self.host, "set_inheritable"))
        self.enterContext(patch.object(self.host, "get_inheritable", return_value=True))
        launch = self.enterContext(patch.object(self.host, "execve"))
        def retain(pins):
            self.assertEqual(len(pins.locks), 2)
            self.assertTrue(all(not os.get_inheritable(fd) for fd in pins.locks.values()))
            pins.close()
            events.append("handoff")
        self.enterContext(patch.object(runtime, "retain_controller", side_effect=retain))
        self.updater()
        events = []
        with patch.object(self.host, "geteuid", return_value=0), \
                patch.object(runtime.pwd, "getpwnam") as account, patch.object(runtime.grp, "getgrnam") as group, \
                patch.object(self.host, "setgroups", side_effect=lambda ids: events.append(ids)), \
                patch.object(self.host, "setgid", side_effect=lambda gid: events.append(gid)), \
                patch.object(self.host, "setuid", side_effect=lambda uid: events.append(uid)):
            account.return_value.pw_uid = 112
            group.return_value.gr_gid = 113
            launch.side_effect = lambda *_: events.append("exec")
            runtime.main(["updater-controller"])
            self.assertEqual(events, ["handoff", [], 113, 112, "exec"])
            account.assert_called_with("latex-renderer-update")
            group.assert_called_with("latex-renderer")

    def test_tagged_controller_health_and_legacy_verification_boundary(self):
        _, _, policy = self.updater()
        self.write("libexec/latex-renderer-updater-transport.mjs", (SCRIPTS / "updater-transport.mjs").read_text())
        policy.write_text(policy.read_text().replace('join(app, "updater"), 0', f'join(app, "updater"), {os.getuid()}'))
        self.write("run/latex-renderer-mutation/mutation.lock", mode=0o440).parent.chmod(0o750)
        self.write("token", "a"*40)
        before = self.write("controller-host.mjs", r"""
import fs from 'node:fs/promises';
import cp from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import net from 'node:net';
import http from 'node:http';
import assert from 'node:assert/strict';
const root = process.env.TMPDIR;
process.env.UPDATE_MANAGER_TOKEN_FILE = root + '/token';
const socket = '/run/latex-renderer/update-manager.sock';
const map = path => {
  if (typeof path !== 'string') return path;
  if (path === socket) return './manager.sock';
  return path.replace(/^\/var\/lib\/latex-renderer\/update-manager/, root + '/state')
    .replace(/^\/opt\/latex-renderer/, root).replace(/^\/run\/latex-renderer/, root + '/run/latex-renderer');
};
for (const key of ['readFile','writeFile','open','chmod','lstat','mkdir','rm','readdir','rename','readlink','stat','realpath']) {
  const original = fs[key];
  fs[key] = async (path, ...args) => {
    if (key === 'rename') args[0] = map(args[0]);
    const result = await original(map(path), ...args);
    if (key === 'realpath' && map(path) !== path) return path;
    if (typeof path === 'string' && (path === '/run' || path.startsWith('/opt/latex-renderer/updater') || path.startsWith('/run/latex-renderer-mutation'))) {
      const owned = info => {info.uid = typeof info.uid === 'bigint' ? 0n : 0; return info;};
      if (key === 'lstat') owned(result);
      if (key === 'open') {
        const stat = result.stat.bind(result);
        result.stat = async options => owned(await stat(options));
      }
    }
    return result;
  };
}
syncBuiltinESMExports();
const spawn = cp.ChildProcess.prototype.spawn;
cp.ChildProcess.prototype.spawn = function(options) {
  // Redirect only after the host dispatch accepted the complete tagged invocation.
  if (options.file === '/usr/bin/flock' && options.args[6] === '/run/latex-renderer/mutation.lock')
    options.args[6] = root + '/run/latex-renderer-mutation/mutation.lock';
  return spawn.call(this, options);
};
const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function(first, ...rest) {
  this.address = () => socket;
  this.once('listening', () => {
    http.get({socketPath:'./manager.sock', path:'/v1/state', headers:{Authorization:'Bearer ' + 'a'.repeat(40)}}, res => {
      res.resume();
      res.once('end', () => {
        assert.equal(res.statusCode, 200);
        for (const [file,args] of [['/usr/local/bin/gh',['attestation','verify','/archive']],
                                   ['find',['/stage','-type','l','-print']]])
          assert.throws(() => cp.spawn(file,args), /supported host/);
        console.log('healthy with legacy verification denied');
        this.close();
      });
    });
  });
  return listen.call(this, typeof first === 'string' ? map(first) : {...first,path:map(first.path)}, ...rest);
};
""")
        for version in ("1.7.2", "1.7.4", "1.7.5", "1.7.6", "1.7.7", "1.7.8"):
            with self.subTest(version=version):
                names = json.loads(subprocess.check_output(["git", "show", f"v{version}:deploy/updater-files.json"]))
                files = {name: subprocess.check_output(["git", "show", f"v{version}:{name}"], text=True)
                         for name in names}
                controller = files["deploy/scripts/update-manager.mjs"]
                self.assertIn('"/usr/local/bin/gh"', controller)
                self.assertIn('runCapture("find"', controller)
                self.slot_fixture(extra=files)
                result = self.run_installed(["updater-controller"], before=before)
                self.assertIn("healthy with legacy verification denied", result.stdout)

    def run_installed(self, args, *, success=True, before=None):
        launch = self.capture_launch()

        def execute(_, argv, env):
            result = self.run_snapshot(argv, env, before=before)
            self.assertEqual(result.returncode == 0, success, result.stderr[-1500:])
            self.result = result

        launch.side_effect = execute
        runtime.main(args)
        launch.assert_called_once()
        return self.result

    def test_rollback_verifies_before_importing_any_slot_module(self):
        _, _, policy = self.updater()
        policy.write_text(policy.read_text().replace('join(app, "updater"), 0', f'join(app, "updater"), {os.getuid()}')
                          .replace('process.getuid() === 0', 'true'))
        files = {"deploy/scripts/install-updater.mjs": """
import './dependency.mjs';
import assert from 'node:assert/strict';
assert.deepEqual(process.argv.slice(2), ['--application-rollback']);
console.log('authenticated installer');
""", "deploy/scripts/dependency.mjs": "export {};", "deploy/scripts/updater-slot-entry.mjs": "export {};"}
        slot = self.slot_fixture(extra=files)
        self.assertIn("authenticated installer", self.run_installed(["rollback-updater"]).stdout)
        for name, body in files.items():
            with self.subTest(name=name):
                self.write(slot / name, "console.log('UNVERIFIED'); throw Error('ran slot');")
                result = self.run_installed(["rollback-updater"], success=False)
                self.assertIn("payload checksum mismatch", result.stderr)
                self.assertNotIn("UNVERIFIED", result.stdout)
                self.write(slot / name, body)

    def test_helper_backup_reader_in_verified_slot(self):
        import pwd
        import sqlite3
        node, _, policy = self.updater()
        local = self.root / "local"
        local.mkdir()
        (local / "node").symlink_to(node)
        (local / "corepack").symlink_to(self.package(node.parent.parent))
        user = pwd.getpwuid(os.getuid()) if os.getuid() else pwd.getpwnam("nobody")
        self.root.chmod(0o755)
        directory = self.root / "database"
        directory.mkdir()
        path = directory / "renderer.sqlite3"
        db = sqlite3.connect(path)
        db.executescript("PRAGMA journal_mode=WAL; CREATE TABLE projects(id);")
        db.close()
        if not os.getuid():
            for item in (directory, path):
                os.chown(item, user.pw_uid, user.pw_gid)
        path.chmod(0o660)
        entry = policy.read_text().replace("/var/lib/latex-renderer/renderer.sqlite3", str(path))
        policy.write_text(entry.replace('join(app, "updater"), 0', f'join(app, "updater"), {os.getuid()}')
                          .replace('process.getuid() === 0', 'true')
                          .replace('[flag, "latex-renderer"]', f'[flag, "{user.pw_name}"]'))
        self.slot_fixture(extra={"deploy/scripts/updater-slot-entry.mjs": entry,
                                 "deploy/scripts/update-manager-helper.mjs": f"""
import assert from 'node:assert/strict';
import {{spawn}} from 'node:child_process';
import {{once}} from 'node:events';
import {{backupReaderArgs}} from './updater-slot-entry.mjs';
const read = (args, uid = {user.pw_uid}) => spawn('/usr/bin/python3', args, {{uid, gid: {user.pw_gid}, env: {{}}}});
assert.throws(() => read(backupReaderArgs, 0), /supported host/);
assert.throws(() => read([...backupReaderArgs, 'extra']), /supported host/);
const reader = read(backupReaderArgs);
const closed = once(reader, 'close');
assert.equal(String((await once(reader.stdout, 'data'))[0]), '1');
reader.stdin.end();
assert.deepEqual(await closed, [0, null]);
"""})
        self.run_installed(["updater-helper"])

    def test_gc_publication_with_tagged_lock_helpers(self):
        _, _, policy = self.updater()
        policy.write_text(policy.read_text().replace('join(app, "updater"), 0', f'join(app, "updater"), {os.getuid()}')
                          .replace('process.getuid() === 0', 'true'))
        releases = self.root / "releases"
        releases.mkdir()
        journal = self.root / "journal"
        journal.mkdir(mode=0o700)
        files = {"deploy/scripts/updater-slot-entry.mjs": (SCRIPTS / "updater-slot-entry.mjs").read_text(),
                 "deploy/scripts/update-recovery-host.mjs": f"""
import assert from 'node:assert/strict';
import {{spawnSync}} from 'node:child_process';
import {{collectReleasePublications}} from './release-publication.mjs';
assert.equal(process.argv[2], 'gc');
assert.throws(() => spawnSync('/usr/bin/systemctl',['stop','latex-renderer-api.service']), /supported host/);
await collectReleasePublications({{releasesRoot:'{releases}', journalRoot:'{journal}'}});
"""}
        pending = ["release-publication.mjs"]
        while pending:
            name = pending.pop()
            if "deploy/scripts/" + name in files:
                continue
            body = (SCRIPTS / name).read_text()
            files["deploy/scripts/" + name] = body
            pending.extend(re.findall(r'from "\./([\w-]+\.mjs)"', body))
        for version in ("1.7.5", "1.7.6", "1.7.7", "1.7.8"):
            with self.subTest(version=version):
                files["deploy/scripts/mutation-lock.mjs"] = predecessor("mutation-lock.mjs", version)
                self.slot_fixture(extra=files)
                abandoned = self.write(journal / "stage.json.next", mode=0o600)
                self.run_installed(["recovery-point", "gc"])
                self.assertFalse(abandoned.exists())
                with (journal / "publication.lock").open() as lock:
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)

    def test_acknowledgement_can_restore_but_not_quiesce(self):
        _, _, policy = self.updater()
        policy.write_text(policy.read_text().replace('join(app, "updater"), 0', f'join(app, "updater"), {os.getuid()}')
                          .replace('process.getuid() === 0', 'true'))
        stub = self.write("capture.mjs", "import cp from 'node:child_process'; cp.spawnSync = (_, args) => args;")
        self.slot_fixture(extra={"deploy/scripts/update-recovery-host.mjs": """
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
assert.equal(process.argv[2], 'acknowledge');
assert.equal(spawnSync('/usr/bin/systemctl',['start','latex-renderer-api.service'])[0], 'start');
assert.equal(spawnSync('/usr/bin/systemctl',['stop','latex-renderer-api.socket'])[0], 'stop');
assert.throws(() => spawnSync('/usr/bin/systemctl',['stop','latex-renderer-api.service']), /supported host/);
assert.throws(() => spawnSync('/usr/bin/systemctl',['stop','latex-renderer-backup.timer']), /supported host/);
"""})
        self.run_installed(["recovery-point", "acknowledge", "rp-1234567890000-012345abcdef"], before=stub)

    def test_early_locks_collector_wins_and_timeout(self):
        launch = self.capture_launch()
        node, _, _ = self.updater()
        slot = self.slot_fixture()
        verify = runtime.check_code_tree
        def inspect(path, *args, **options):
            if path == str(slot):
                for selected in (slot, node.parent.parent):
                    lock = self.root / "generation-locks" / (hashlib.sha256(os.fsencode(selected)).hexdigest() + ".lock")
                    self.assertEqual(stat.S_IMODE(lock.stat().st_mode), 0o600)
                    with lock.open() as stream, self.assertRaises(BlockingIOError):
                        fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return verify(path, *args, **options)
        with patch.object(runtime, "check_code_tree", side_effect=inspect):
            runtime.main(["updater-controller"])
        launch.reset_mock()
        lock = self.root / "generation-locks" / (hashlib.sha256(os.fsencode(slot)).hexdigest() + ".lock")
        with lock.open() as stream, patch.object(runtime.time, "monotonic", side_effect=[0, 0, 6]):
            fcntl.flock(stream, fcntl.LOCK_EX)
            with patch.object(sys, "stderr", io.StringIO()) as output, self.assertRaises(SystemExit) as exit_status:
                runtime.cli(["updater-controller"])
            self.assertEqual(exit_status.exception.code, 75)
            self.assertIn(str(slot), output.getvalue())
            self.assertIn("Retry", output.getvalue())
            self.assertNotIn(runtime.REPAIR, output.getvalue())
        original = fcntl.flock
        def collect(fd, operation):
            if os.readlink(f"/proc/self/fd/{fd}") == str(lock):
                with lock.open() as collector:
                    original(collector, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    shutil.rmtree(slot)
            original(fd, operation)
        with patch.object(fcntl, "flock", side_effect=collect), self.assertRaises(FileNotFoundError):
            runtime.main(["updater-controller"])
        launch.assert_not_called()

    def test_isolated_build_and_driver_keep_runtime_pinned(self):
        node, _, _ = self.updater()
        shutil.copyfile(os.environ["FIXTURE_NODE"], node)
        base = node.parent.parent
        corepack = self.package(base)
        local = self.root / "local"
        local.mkdir()
        (local / "node").symlink_to(node)
        (local / "corepack").symlink_to(corepack)
        directory = self.root / "update-staging/n624-initial-abcdef/build-input"
        worker = self.write(directory / "release-build-worker.mjs")
        archive = self.write(directory / "source.tar.gz", "verified")
        lock = self.root / "generation-locks" / (hashlib.sha256(os.fsencode(base)).hexdigest() + ".lock")
        def run(pins, unit, argv, worker_args):
            self.assertEqual(list(pins.locks), [str(base)])
            self.assertEqual(argv[0], "/usr/bin/systemd-run")
            self.assertIn("--wait", argv)
            self.assertIn("--property=DynamicUser=yes", argv)
            self.assertIn("--setenv=LATEX_RENDERER_COREPACK=" + str(corepack), argv)
            self.assertEqual(worker_args[:3], [str(node), str(worker), str(archive)])
            self.assertIn(runtime.BUILD_UNSET, argv)
            with lock.open() as stream, self.assertRaises(BlockingIOError):
                fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return 0
        args = ["isolated-build", "lr-build-" + "a"*22, str(directory), "1.7.9",
                hashlib.sha256(archive.read_bytes()).hexdigest()]
        with patch.object(runtime, "run_build", side_effect=run) as command:
            runtime.main(args)
            command.assert_called_once()
            with self.assertRaises(ValueError):
                runtime.main([*args, "--property=User=root"])
        with lock.open() as stream:
            fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
        release = self.root / "releases/verified"
        driver = self.write(release / "deploy/scripts/install-host.sh", f"""
# Guarded driver body
test "$PATH" = "{runtime.SYSTEM_PATH}"
test -z "${{NODE_OPTIONS:-}}"
! /usr/bin/flock -n '{lock}' /usr/bin/true
/usr/bin/unlink '{local}/node'
"$LATEX_RENDERER_DEPLOY_NODE" -e 'require("node:fs").writeFileSync("result",process.execPath)'
""")
        with patch.dict(os.environ, PATH="/bad", NODE_OPTIONS="--bad", LATEX_RENDERER_DEPLOY_NODE="/bad"):
            pid = os.fork()
            if not pid:
                try:
                    runtime.main(["deployment-driver", "install-host", str(release)])
                finally:
                    os._exit(1)
            self.assertEqual(os.waitpid(pid, 0)[1], 0)
        self.assertEqual((release / "result").read_text(), str(node))
        (local / "node").symlink_to(node)
        driver.chmod(0o666)
        with self.assertRaisesRegex(ValueError, "sealed"):
            runtime.main(["deployment-driver", "install-host", str(release)])

    def test_interrupted_build_wait_leaves_pins_until_unit_stops(self):
        base = self.updater()[0].parent.parent
        lock = self.root / "generation-locks" / (hashlib.sha256(os.fsencode(base)).hexdigest() + ".lock")
        unit = "lr-build-" + "a"*22
        state = self.write("unit-state", "active")
        notify = self.enterContext(socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM))
        notify.bind("")
        notify.settimeout(5)
        address = "@" + notify.getsockname()[1:].decode()
        # Model the two manager requests. Use real independent processes for
        # the worker and holder, and interrupt the launcher after readiness.
        popen = subprocess.Popen
        def start_holder(argv, **options):
            self.assertIn("--service-type=notify", argv)
            self.assertIn(runtime.BUILD_UNSET, argv)
            self.assertEqual(argv[-8:], ["/usr/bin/python3", "-I", "-B", "-S", runtime.LIBEXEC +
                                         "/privileged-runtime.py", "build-pins", unit, str(base)])
            self.holder = popen([*argv[-8:-4], __file__, "exec-build-pins", str(self.root), *argv[-3:]],
                                env={"NOTIFY_SOCKET": address})
            self.addCleanup(self.holder.wait, 5)
            self.addCleanup(self.holder.kill)
            self.assertEqual(notify.recv(32), b"READY=1")
            return subprocess.CompletedProcess(argv, 0)

        def start_worker(argv, **options):
            self.assertEqual(argv[0], "/usr/bin/systemd-run")
            holder = unit.replace("lr-build-", "lr-pins-") + ".service"
            self.assertEqual(argv[1:4], ["--property=BindsTo=" + holder, "--property=After=" + holder,
                                        "--property=KillSignal=SIGKILL"])
            self.assertIn("--property=FileDescriptorStoreMax=1", argv)
            self.assertIn("build-store " + str(base), " ".join(argv))
            self.worker = popen(argv[argv.index(runtime.BUILD_ENTRY) + 2:], stdout=subprocess.PIPE, **options)
            self.addCleanup(self.worker.stdout.close)
            self.addCleanup(self.worker.wait, 5)
            self.addCleanup(self.worker.kill)
            raise InterruptedError()

        def manager(argv, **options):
            return (start_holder if "--service-type=notify" in argv else start_worker)(argv, **options)

        with patch.object(subprocess, "run", side_effect=manager), self.assertRaises(InterruptedError), \
                runtime.GenerationPins() as pins:
            pins.pin(str(base))
            runtime.run_build(pins, unit, ["/usr/bin/systemd-run"],
                              ["/bin/sh", "-c", "echo running; exec /usr/bin/sleep 30"])
        import select
        self.assertTrue(select.select([self.worker.stdout], [], [], 3)[0])
        self.assertEqual(self.worker.stdout.readline(), b"running\n")
        state.write_text("deactivating")
        with lock.open() as stream, self.assertRaises(BlockingIOError):
            fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
        self.worker.terminate()
        self.worker.wait(5)
        state.write_text("inactive")
        self.assertEqual(self.holder.wait(6), 0)
        with lock.open() as stream:
            fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)

    def test_service_locks_last_until_exit_for_both_transports_and_helper(self):
        node, _, policy = self.updater()
        shutil.copyfile(os.environ["FIXTURE_NODE"], node)
        base = node.parent.parent
        entry = self.package(base)
        local = self.root / "local"
        local.mkdir()
        (local / "node").symlink_to(node)
        (local / "corepack").symlink_to(entry)
        self.write("libexec/latex-renderer-updater-transport.mjs", (SCRIPTS / "updater-transport.mjs").read_text())
        release = self.root / "releases/live"
        release.mkdir(parents=True)
        (self.root / "current").symlink_to("releases/live")
        contents = """
import assert from 'node:assert/strict';
import {execFileSync, spawn, spawnSync} from 'node:child_process';
import {closeSync, fstatSync, openSync, readdirSync, readlinkSync} from 'node:fs';
import {once} from 'node:events';
assert.equal(process.cwd() + '/deploy/scripts', import.meta.dirname);
const fds = process.env.LATEX_RENDERER_GENERATION_FDS?.split(',').map(Number);
if (process.env.LATEX_RENDERER_UPDATER_RELEASE) {
  assert.equal(fds.length, 3);
  for (const fd of fds) assert(fstatSync(fd).isFile());
} else {
  assert.equal(fds, undefined);
  assert.notEqual(process.getuid(), 0);
  for (const fd of readdirSync('/proc/self/fd')) {
    try { assert(!readlinkSync('/proc/self/fd/' + fd).includes('/generation-locks/')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}
for (const run of [execFileSync, spawnSync, spawn])
  assert.throws(() => run('/usr/bin/true', []), /supported host/);
assert.throws(() => spawn('/usr/bin/mount', ['--bind','--no-canonicalize','/a','/b']), /supported host/);
assert.throws(() => spawn('/usr/bin/systemctl', ['start','nginx.service']), /supported host/);
assert.throws(() => spawn('/usr/bin/systemctl', ['stop','--now','latex-renderer-api.service']), /supported host/);
assert.throws(() => spawn('/usr/bin/systemd-run', ['--wait','/usr/bin/true']), /supported host/);
assert.throws(() => spawn('/usr/bin/flock', ['3','/bin/true']), /supported host/);
assert.throws(() => spawn('/usr/bin/tar', ['-tzf','/archive','--verbose']), /supported host/);
if (fds) {
  const independent = openSync(readlinkSync('/proc/self/fd/' + fds[0]), 'r');
  const child = spawn('/usr/bin/flock', ['--exclusive','--nonblock','--conflict-exit-code','75','3'],
                      {stdio:['ignore','ignore','ignore',independent]});
  assert.deepEqual(await once(child,'exit'), [75,null]);
  closeSync(independent);
}
const result = execFileSync('/usr/bin/id', ['-u','root'], {encoding:'utf8'});
assert.equal(result.trim(), '0');
// The real helper receives a complete request before admission. Keep its
// lifetime barrier independent of the request stream.
if (fds) {
  const input = [];
  for await (const chunk of process.stdin) input.push(chunk);
  assert.equal(Buffer.concat(input).toString(), JSON.stringify({verb:"prepare-host-mutation"}) + String.fromCharCode(10));
  const deadline = setTimeout(() => process.exit(1), 30000);
  process.once("SIGUSR2", () => clearTimeout(deadline));
}
const listen = process.env.LISTEN_PID;
if (listen) assert.equal(process.env.LISTEN_FDNAMES, 'manager');
console.log(JSON.stringify([process.pid, process.execPath, process.argv[1],
  listen, listen && fstatSync(3).ino]));
if (!fds) for await (const chunk of process.stdin) break;
"""
        # Root runners exercise setgroups/setgid/setuid to nobody. A normal
        # developer checkout already executes the controller as a non-root UID.
        self.root.chmod(0o755)
        original = policy.read_text()
        for mode in ("socket", "classic", "helper"):
            with self.subTest(mode=mode), socket.socket(socket.AF_UNIX) as sock:
                slot = self.slot_fixture(contents, socket_capable=mode != "classic")
                if os.geteuid() != 0:
                    policy.write_text(original.replace('join(app, "updater"), 0', f'join(app, "updater"), {os.getuid()}')
                                      .replace('process.getuid() === 0', str(mode == "helper").lower()))
                with subprocess.Popen(
                    ["/usr/bin/python3", "-I", "-B", "-S", __file__, "exec-slot", str(self.root), mode, str(sock.fileno())],
                    stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, pass_fds=(sock.fileno(),),
                ) as child:
                    try:
                        if mode == "helper":
                            child.stdin.write(json.dumps({"verb": "prepare-host-mutation"}, separators=(",", ":")).encode() + b"\n")
                            child.stdin.close()
                            child.stdin = None
                        import select
                        self.assertTrue(select.select([child.stdout], [], [], 10)[0])
                        line = child.stdout.readline()
                        self.assertTrue(line, child.stderr.read()[-1600:] if not line else "")
                        name = "update-manager-helper" if mode == "helper" else "update-manager"
                        self.assertEqual(json.loads(line), [
                            child.pid, str(node), str(slot / f"deploy/scripts/{name}.mjs"),
                            str(child.pid) if mode == "socket" else None,
                            os.fstat(sock.fileno()).st_ino if mode == "socket" else None,
                        ])
                        for path in ((base, slot, release) if mode == "helper" else (base, slot)):
                            lock = self.root / "generation-locks" / (hashlib.sha256(os.fsencode(path)).hexdigest() + ".lock")
                            with lock.open() as stream, self.assertRaises(BlockingIOError):
                                fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
                        subprocess.run([os.environ["FIXTURE_NODE"], "--input-type=module", "-e", """
import {cleanGenerations} from './deploy/scripts/refresh-host-runtime.mjs';
import {coordinateCollection} from './deploy/scripts/updater-slot-entry.mjs';
import {rm} from 'node:fs/promises';
import {dirname} from 'node:path';
const [app, slot] = process.argv.slice(1);
await cleanGenerations([], app + '/host-runtime', process.getuid());
coordinateCollection(dirname(slot), app, process.getuid());
await rm(slot, {recursive:true});
""", self.root, slot], check=True)
                        self.assertTrue(node.exists() and slot.exists())
                    finally:
                        if mode == "helper":
                            child.send_signal(signal.SIGUSR2)
                            _, stderr = child.communicate(timeout=10)
                        else:
                            _, stderr = child.communicate(input=b"x", timeout=10)
                    self.assertEqual(child.returncode, 0, stderr[-1000:])
                    for lock in (self.root / "generation-locks").glob("*.lock"):
                        subprocess.run(["/usr/bin/flock", "--timeout", "3", str(lock), "/usr/bin/true"], check=True)

    def test_controller_rejects_missing_or_wrong_manager_pins(self):
        active = self.updater()[0]
        with runtime.GenerationPins() as pins, patch.dict(os.environ, clear=True):
            pins.pin(str(active))
            with self.assertRaisesRegex(ValueError, "Missing systemd generation store.*prepare-host"):
                pins.store()
            with self.assertRaisesRegex(ValueError, "Missing systemd generation descriptors.*prepare-host"):
                runtime.retain_controller(pins)
            os.environ.update(LISTEN_PID=str(os.getpid()), LISTEN_FDS="1", LISTEN_FDNAMES="generation")
            with patch.object(self.host, "fstat", side_effect=lambda fd: self.root.stat() if fd == 3 else os.fstat(fd)):
                with self.assertRaisesRegex(ValueError, "changed since preparation"):
                    runtime.retain_controller(pins)

    def test_controller_stopped_if_either_holder_dies_first(self):
        import select
        lock = self.write("lock")
        for victim in ("parent", "child"):
            with self.subTest(victim=victim), subprocess.Popen(
                ["/usr/bin/python3", "-I", "-B", "-S", __file__, "exec-holder", lock],
                stdout=subprocess.PIPE, env={},
            ) as controller:
                try:
                    self.assertTrue(select.select([controller.stdout], [], [], 5)[0])
                    parent, child = json.loads(controller.stdout.readline())
                    for pid in (parent, child):
                        os.kill(pid, signal.SIGTERM)
                    with lock.open() as collector, self.assertRaises(BlockingIOError):
                        fcntl.flock(collector, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    os.kill(parent if victim == "parent" else child, signal.SIGKILL)
                    self.assertEqual(controller.wait(5), -signal.SIGKILL)
                    subprocess.run(["/usr/bin/flock", "--timeout", "3", lock, "/usr/bin/true"], check=True)
                finally:
                    controller.kill()

    def test_controller_survives_simultaneous_holder_loss_with_store_pinned(self):
        for startup in (True, False):
            with self.subTest(startup=startup):
                self.check_simultaneous_loss(startup)

    def check_simultaneous_loss(self, startup):
        import select
        lock = self.write("generation.lock")
        with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as manager:
            manager.bind("")
            manager.settimeout(5)
            with subprocess.Popen(
                ["/usr/bin/python3", "-I", "-B", "-S", __file__, "exec-holder", lock],
                env={"NOTIFY_SOCKET": "@" + manager.getsockname()[1:].decode(), "FIXTURE_NODE": os.environ["FIXTURE_NODE"]},
                stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            ) as controller:
                try:
                    self.assertIn(b"FDSTOREREMOVE=1", manager.recv(128))
                    message, [stored], _, _ = socket.recv_fds(manager, 128, 1)
                    self.assertIn(b"FDSTORE=1", message)
                    with os.fdopen(stored) as pin:
                        message, [barrier], _, _ = socket.recv_fds(manager, 128, 1)
                        os.close(barrier)
                        self.assertEqual(message, b"BARRIER=1")
                        self.assertTrue(os.path.samestat(os.fstat(pin.fileno()), lock.stat()))
                        self.assertTrue(select.select([controller.stdout], [], [], 5)[0])
                        holders = json.loads(controller.stdout.readline())

                        def start_node():
                            controller.stdin.write(b"x")
                            controller.stdin.flush()
                            self.assertTrue(select.select([controller.stdout], [], [], 5)[0])
                            self.assertEqual(controller.stdout.readline(), b"ready\n")

                        if not startup:
                            start_node()
                        for pid in holders:
                            os.kill(pid, signal.SIGSTOP)
                        for pid in holders:
                            with os.fdopen(os.pidfd_open(pid), "rb", buffering=0) as peer:
                                os.kill(pid, signal.SIGKILL)
                                self.assertTrue(select.select([peer], [], [], 5)[0])
                        if startup:
                            with lock.open() as collector, self.assertRaises(BlockingIOError):
                                fcntl.flock(collector, fcntl.LOCK_EX | fcntl.LOCK_NB)
                            start_node()
                        with lock.open() as collector, self.assertRaises(BlockingIOError):
                            fcntl.flock(collector, fcntl.LOCK_EX | fcntl.LOCK_NB)
                        self.assertIsNone(controller.poll())
                        controller.terminate()
                        controller.wait(5)
                    with lock.open() as collector:
                        fcntl.flock(collector, fcntl.LOCK_EX | fcntl.LOCK_NB)
                finally:
                    controller.kill()

    def test_server_preserves_nested_guard_status(self):
        hook = self.write("guard-status.mjs", """
import cp from 'node:child_process';
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import assert from 'node:assert/strict';
process.geteuid = () => 0;
const status = Number(process.env.FIXTURE_STATUS);
fs.realpath = async path => path;
fs.lstat = async path => ({uid:0, mode:0o755, isFile:()=>true, isDirectory:()=>true});
cp.execFileSync = (file,args) => {
  assert.equal(file, '/usr/bin/python3');
  assert.deepEqual(args, ['-I','-B','-S','/usr/local/libexec/privileged-runtime.py','recovery-point','status']);
  throw Object.assign(new Error('fixture failure'), {status});
};
syncBuiltinESMExports();
""")
        for code in (1, 69, 75, 79):
            with self.subTest(code=code):
                result = subprocess.run(
                    [os.environ["FIXTURE_NODE"], "--import", hook.as_uri(),
                     SCRIPTS / "n624-latex-server.mjs", "recovery", "status"],
                    env={"FIXTURE_STATUS": str(code)}, capture_output=True, text=True, timeout=10)
                self.assertEqual(result.returncode, code, result.stderr)
                self.assertIn("n624-latex: fixture failure", result.stderr)

    def test_compact_interactive_setup_uses_updater_check(self):
        subprocess.run([os.environ["FIXTURE_NODE"], "--input-type=module", "-e", """
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
const calls = [];
cp.execFileSync = (file, args) => { calls.push([file, ...args]); throw new Error('checked'); };
syncBuiltinESMExports();
const {prepareIdleActivation} = await import('./deploy/scripts/http-services.mjs');
const values = {RENDERER_RUNTIME_MODE:'compact', WORKER_IDLE_ENABLED:'true', HTTP_IDLE_ENABLED:'true'};
assert.throws(() => prepareIdleActivation(process.cwd(), {values}), /checked/);
assert.deepEqual(calls, [['/usr/bin/python3','-I','-B','-S','/usr/local/libexec/privileged-runtime.py','updater-check']]);
"""], check=True, env={})

    def test_installed_launcher_dispatches_recovery_before_current(self):
        current = self.write("current/deploy/scripts/n624-latex-server.mjs", "process.exit(88)")
        self.write("id", "#!/bin/sh\nexit 89\n", 0o755)
        alias = self.write("node", "#!/bin/sh\nexit 90\n", 0o755)
        guard = self.write("guard.py", """
import json, os, sys
assert sys.flags.isolated and sys.flags.dont_write_bytecode and sys.flags.no_site
assert "NODE_OPTIONS" not in os.environ
print(json.dumps([os.environ["PATH"], *sys.argv[1:]]))
""")
        launcher = (SCRIPTS / "n624-latex-launcher.sh").read_text()
        self.assertLess(launcher.index("export PATH=" + runtime.SYSTEM_PATH), launcher.index("/usr/bin/id"))
        launcher = launcher.replace("/usr/bin/id -u", "echo 0").replace("/usr/local/bin/node", str(alias))
        launcher = launcher.replace("/opt/latex-renderer", str(self.root)).replace(
            "/usr/local/libexec/privileged-runtime.py", str(guard))
        def server(*args):
            return subprocess.run(["/bin/sh", "-c", launcher, "n624-latex", "server", *args],
                                  env={"PATH": str(self.root), "NODE_OPTIONS": "--invalid"},
                                  capture_output=True, text=True)
        def run(*args):
            return server("recovery", *args)
        self.assertEqual(run("acknowledge", "rp-1234567890000-012345ABCDEf").returncode, 64)
        self.assertEqual(json.loads(server("setup", "--plan").stdout),
                         [runtime.SYSTEM_PATH, "setup-server", "setup", "--plan"])
        self.assertEqual(json.loads(server("--help").stdout),
                         [runtime.SYSTEM_PATH, "setup-server", "setup", "--help"])
        self.assertEqual(server("--help", "extra").returncode, 64)
        for installed in (True, False):
            if not installed:
                current.unlink()
            for invalid in (["recovery status"], ["setup --plan"], ["unknown"], []):
                self.assertEqual(server(*invalid).returncode, 64)
            for args in (["status"], ["acknowledge", "rp-1234567890000-012345abcdef"]):
                result = run(*args)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(json.loads(result.stdout), [runtime.SYSTEM_PATH, "recovery-point", *args])
            for args in ([], ["gc"], ["status", "extra"], ["acknowledge"]):
                self.assertEqual(run(*args).returncode, 64)

        apt = (SCRIPTS.parent / "apt/launcher.sh").read_text().replace("/usr/bin/id -u", "echo 0")
        apt = apt.replace("/opt/latex-renderer", str(self.root)).replace("/usr/lib/n624-latex", str(self.root))
        apt = apt.replace("/usr/local/libexec/privileged-runtime.py", str(guard))
        def package(*args):
            return subprocess.run(["/bin/sh", "-c", apt, "n624-latex", "server", *args],
                                  capture_output=True, text=True)
        self.write("runtime/bin/node", "#!/bin/sh\nexit 42\n", 0o755)
        self.assertEqual(package("setup").returncode, 42)
        self.write("server/deploy/scripts/privileged-runtime.py", guard.read_text())
        (self.root / "current").rename(self.root / "release")
        (self.root / "current").symlink_to("release")
        self.assertEqual(json.loads(package("--help").stdout),
                         [runtime.SYSTEM_PATH, "setup-server", "setup", "--help"])
        self.assertEqual(package("--help", "extra").returncode, 64)
        for invalid in ([], ["unknown"], ["setup --plan"]):
            result = package(*invalid)
            self.assertEqual(result.returncode, 64)
            self.assertIn("Usage: n624-latex server", result.stderr)
        for args in ([], ["upgrade"], ["upgrade", "latest"], ["upgrade", "1.7.9\n"],
                     ["upgrade", "1.07.9"], ["upgrade", "1.7.9", "extra"], ["recover", "1.7.9"]):
            self.assertEqual(package("updater-bootstrap", *args).returncode, 64)
        self.assertEqual(package("updater-bootstrap", "upgrade", "1.7.9").returncode, 69)
        self.write("server/deploy/scripts/upgrade-updater.sh",
                   (SCRIPTS / "upgrade-updater.sh").read_text().replace("/usr/lib/n624-latex", str(self.root)))
        self.write("server/deploy/scripts/upgrade-updater.mjs")
        for args in (["upgrade", "v" + CANDIDATE], ["recover"]):
            self.assertEqual(json.loads(package("updater-bootstrap", *args).stdout),
                             [runtime.SYSTEM_PATH, "updater-bootstrap", *args])
        self.assertEqual(json.loads(package("config", "status").stdout),
                         [runtime.SYSTEM_PATH, "setup-server", "config", "status"])
        guard.unlink()
        self.assertEqual(package("recovery", "acknowledge", "bad").returncode, 64)
        self.assertEqual(package("recovery", "status").returncode, 69)
        for point in ("bad", "rp-1234567890000-012345abcdeF", "rp-1234567890000-012345abcdef\n"):
            self.assertEqual(run("acknowledge", point).returncode, 64)
        missing = run("status")
        self.assertEqual(missing.returncode, 69)
        self.assertIn("Install the verified", missing.stderr)

    def test_apt_delegates_unprivileged_installed_config_and_auth(self):
        entry = self.write("release/deploy/scripts/n624-latex-server.mjs",
                           "console.log(JSON.stringify(process.argv.slice(2)))")
        (self.root / "current").symlink_to("release")
        managed = self.root / "local/n624-latex"
        apt = (SCRIPTS.parent / "apt/launcher.sh").read_text()
        apt = apt.replace("/usr/bin/id -u", "echo 1000").replace("/opt/latex-renderer", str(self.root))
        apt = apt.replace("/usr/local/bin/n624-latex", str(managed)).replace("= 0:755", f"= {os.getuid()}:755")
        launcher = (SCRIPTS / "n624-latex-launcher.sh").read_text()
        launcher = launcher.replace("/usr/bin/id -u", "echo 1000").replace("/opt/latex-renderer", str(self.root))
        launcher = launcher.replace("/usr/local/bin/node", os.environ["FIXTURE_NODE"])

        def package(*args):
            return subprocess.run(["/bin/sh", "-c", apt, "n624-latex", "server", *args],
                                  env={"NODE_OPTIONS": "--invalid"}, capture_output=True, text=True, timeout=5)

        def unavailable():
            result = package("config", "status")
            self.assertEqual(result.returncode, 69, result.stderr)
            self.assertIn(str(managed), result.stderr)
            self.assertNotIn("Retry", result.stderr)

        unavailable()
        self.write(managed, "#!/bin/sh\nexit 88\n", 0o755)
        unavailable()
        self.write(managed, launcher, 0o755)
        for verb in ("config", "auth"):
            result = package(verb, "--help")
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(result.stdout), [verb, "--help"])
        managed.rename(managed.with_suffix(".sh"))
        managed.symlink_to("n624-latex.sh")
        unavailable()
        managed.unlink()
        self.write(managed, launcher, 0o755)
        entry.unlink()
        unavailable()  # Avoid a loop through the managed launcher's APT fallback.

    def test_recovery_point_commands_require_the_selected_slot(self):
        launch = self.capture_launch()
        _, _, entry = self.updater()
        for args in (["gc"], ["create"], ["status"], ["acknowledge", "rp-1234567890000-012345abcdef"]):
            runtime.main(["recovery-point", *args])
            _, argv, env = launch.call_args.args
            self.assertEqual(argv[2:], [str(entry), "points", *args])
            self.assertEqual(len(env["LATEX_RENDERER_GENERATION_FDS"].split(",")), 2)
        for args in (["acknowledge", "1"], ["gc", "other"], ["start"]):
            with self.assertRaises(ValueError):
                runtime.main(["recovery-point", *args])
        self.assertEqual(launch.call_count, 4)

    def test_deployment_account_keeps_checked_tools_for_each_step(self):
        node, _, _ = self.updater()
        base = node.parent.parent
        entry = self.package(base)
        local = self.root / "local"
        local.mkdir()
        (local / "node").symlink_to(node)
        (local / "corepack").symlink_to(entry)
        source = self.root / "releases/verified"
        build = self.root / "build"
        build.mkdir()
        source.mkdir(parents=True)
        self.host.owners[str(build)] = 1234
        commands, failures = [], []

        def run(argv, **options):
            if argv[0] == "/usr/bin/systemctl":
                return subprocess.CompletedProcess(argv, 5, stderr="")
            self.assertEqual(argv[0], "/usr/bin/systemd-run")
            self.assertIn("--property=FileDescriptorStoreMax=2", argv)
            self.assertRegex(next(arg for arg in argv if arg.startswith("--unit=")),
                             r"^--unit=lr-deploy-[0-9a-f]{32}\.service$")
            self.assertIn("build-store " + str(base) + " " + str(source), " ".join(argv))
            self.assertEqual(options["env"], runtime.clean_environment())
            self.assertEqual(json.loads(options["input"])["PATH"], runtime.SYSTEM_PATH)
            argv = argv[argv.index(runtime.BUILD_ENTRY) + 2:]
            self.assertEqual(argv[:5], ["/usr/sbin/runuser", "-u", "deploy", "--", "/usr/bin/env"])
            self.assertTrue(options["close_fds"])
            self.assertIn("PATH=" + str(node.parent) + ":" + str(build) + "/.deployment-tooling/bin:/usr/bin:/bin", argv)
            for path in (base, source):
                lock = self.root / "generation-locks" / (hashlib.sha256(os.fsencode(path)).hexdigest() + ".lock")
                with lock.open() as stream, self.assertRaises(BlockingIOError):
                    fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
            commands.append(argv)
            failed = "prepare" in argv and failures and failures.pop(0)
            return subprocess.CompletedProcess(argv, failed or 0, "pnpm@11.24.0")

        args = ["deployment-run", "deploy", str(build), str(source)]
        with patch.object(runtime.pwd, "getpwnam") as account, patch.object(subprocess, "run", side_effect=run):
            account.return_value.pw_uid = 1234
            account.return_value.pw_dir = "/home/deploy"
            runtime.main([*args, "prepare"])
            runtime.main([*args, "install", "--frozen-lockfile"])
            self.assertEqual(commands[2][-6:-3], [str(node), str(entry), "enable"])
            self.assertEqual(commands[3][-5:], [str(node), str(entry), "prepare", "pnpm@11.24.0", "--activate"])
            self.assertEqual(commands[4][-6:-4], ["/bin/sh", str(source / "deploy/scripts/deployment-pnpm.sh")])
            with self.assertRaisesRegex(ValueError, "Unsupported deployment"):
                runtime.main([*args, "exec", "node", "/other.mjs"])
            with patch.object(runtime.time, "sleep") as sleep:
                for codes, attempts, status in (([1, 1], 3, 0), ([1, 1, 1], 3, 1), ([143], 1, 143)):
                    del commands[5:]
                    failures[:] = codes
                    try:
                        runtime.main([*args, "prepare"])
                        result = 0
                    except SystemExit as error:
                        result = error.code
                    self.assertEqual((result, sum("prepare" in argv for argv in commands[5:])), (status, attempts))
                self.assertEqual([call.args for call in sleep.call_args_list], [(5,), (10,)] * 2)
            del commands[5:]
            account.return_value.pw_uid = 0
            with self.assertRaisesRegex(ValueError, "build directory"):
                runtime.main([*args, "prepare"])
            self.assertEqual(len(commands), 5)

    def test_backup_child_uses_checked_imports_without_service_descriptors(self):
        launch = self.capture_launch()
        _, release, _ = self.boot_fixture()
        (self.root / "host-runtime/active").symlink_to(self.selected.parent.parent.name)
        self.write(release / "deploy/scripts/backup-control.mjs", """
import {execFileSync} from 'node:child_process';
import {openSync} from 'node:fs';
const file = openSync(import.meta.filename, 'r');
execFileSync('/proc/self/exe', [import.meta.dirname + '/restore-test.mjs', '/proc/' + process.pid + '/fd/' + file],
             {stdio:'inherit'});
""")
        self.write(release / "packages/database/src/storage-file.ts", "export const value: string = 'checked';")
        self.write(release / "deploy/scripts/restore-test.mjs", """
import assert from 'node:assert/strict';
import {readdirSync, readlinkSync} from 'node:fs';
import {value} from '../../packages/database/src/storage-file.ts';
assert.equal(process.env.LATEX_RENDERER_GENERATION_FDS, undefined);
for (const fd of readdirSync('/proc/self/fd')) {
  let path;
  try { path = readlinkSync('/proc/self/fd/' + fd); } catch { continue; }
  assert(!path.includes('/generation-locks/') && !path.endsWith('/backup-control.mjs'));
}
console.log(value);
""")

        def check_snapshot(_, argv, env):
            self.assertEqual(len(env["LATEX_RENDERER_GENERATION_FDS"].split(",")), 2)
            result = subprocess.run(argv, env=dict(env, TMPDIR=str(self.root)), cwd=release,
                                    pass_fds=tuple(map(int, env["LATEX_RENDERER_GENERATION_FDS"].split(","))),
                                    capture_output=True, text=True, timeout=10)
            self.assertEqual(result.returncode, 0, result.stderr[-1400:])
            self.assertEqual(result.stdout.strip(), "checked")

        launch.side_effect = check_snapshot
        runtime.main(["backup", "verify-latest"])
        script = release / "deploy/scripts/backup-control.mjs"
        script.write_text(script.read_text().replace("'/proc/self/exe', [import.meta.dirname + '/restore-test.mjs'",
                                                   "'/usr/local/bin/node', ['deploy/scripts/restore-test.mjs'"))
        runtime.main(["backup", "verify-latest"])

    def test_generation_lock_checks_selection_and_directory(self):
        base = self.root / "releases/first"
        base.mkdir(parents=True)
        original = fcntl.flock

        def replace(fd, flags):
            original(fd, flags)
            base.rename(base.with_name("old"))
            base.mkdir()

        with patch.object(fcntl, "flock", side_effect=replace), self.assertRaisesRegex(ValueError, "generation changed"):
            with runtime.generation_lock(str(base)):
                self.fail("Expected generation validation")
        (self.root / "generation-locks").chmod(0o775)
        with self.assertRaisesRegex(ValueError, "sealed root-owned"):
            with runtime.generation_lock(str(base)):
                self.fail("Expected lock directory validation")


def exec_build_pins(root, *args):
    runtime.APP = root
    runtime.os = HostFixture(root)
    runtime.build_state = lambda _: Path(root, "unit-state").read_text()
    runtime.main(list(args))


def exec_slot(root, mode, socket_fd):
    runtime.APP = root
    runtime.LIBEXEC = root + "/libexec"
    runtime.LOCAL_BIN = root + "/local"
    runtime.os = HostFixture(root)
    if mode == "helper":
        runtime.MUTATION_PATH = root + "/mutation.lock"
        runtime.grp.getgrnam = lambda _: grp.struct_group(("latex-renderer", "", 0, []))
    if mode != "helper":
        if os.geteuid() == 0:
            user = runtime.pwd.getpwnam("nobody")
            group = runtime.grp.getgrgid(user.pw_gid)
            runtime.pwd.getpwnam = lambda _: user
            runtime.grp.getgrnam = lambda _: group
        else:
            runtime.drop_controller_credentials = lambda: None
        # Simulate systemd's socket and appended store descriptors.
        with runtime.GenerationPins() as pins:
            runtime.active_node(pins)
            runtime.selected_slot(pins)
            copies = [fcntl.fcntl(fd, fcntl.F_DUPFD_CLOEXEC, 20) for fd in pins.locks.values()]
        os.dup2(int(socket_fd), 3, inheritable=True)
        for index, fd in enumerate(copies, 4):
            os.dup2(fd, index)
            os.close(fd)
        os.environ.update(LISTEN_PID=str(os.getpid()), LISTEN_FDS="3", LISTEN_FDNAMES="manager:generation:generation")
    runtime.main(["updater-helper" if mode == "helper" else "updater-controller"])


class PublishedRecovery(RuntimeFixture):
    def test_tagged_manager_restore_compatibility(self):
        _, release, _ = self.boot_fixture()
        tools = str(self.selected.parent)
        for version in ("1.7.2", "1.7.4"):
            self.legacy_release(release, version)
            with (patch.dict(os.environ, LATEX_RENDERER_TOOL_GENERATION=tools, RENDERER_RUNTIME_MODE="classic"),
                  patch.object(runtime, "exec_shell") as shell, runtime.GenerationPins() as pins):
                runtime.legacy_unit(pins, "restore-managed-runtime")
                if version == "1.7.2":
                    shell.assert_not_called()
                else:
                    self.assertEqual(shell.call_args.args[3][-2:], ["--cold", "--defer-rebuild"])

    def test_tagged_image_settings_and_output_entry(self):
        _, release, _ = self.boot_fixture()
        self.legacy_release(release, "1.7.4")
        tools = str(self.selected.parent)
        settings = {}
        for script in ("restore-managed-runtime", "wait-rootless-docker", "wait-image-manager-http"):
            for name in re.findall(r"\$\{([A-Z_]+):-", predecessor(script + ".sh")):
                if name != "IMAGE_MANAGER_REPO_ROOT":
                    settings[name] = "configured"
        self.assertIn("RENDERER_ENV_FILE", settings)
        with (patch.dict(os.environ, settings, LATEX_RENDERER_TOOL_GENERATION=tools, NODE_OPTIONS="ignored"),
              patch.object(runtime, "_run_node") as launch, runtime.GenerationPins() as pins):
            runtime.legacy_unit(pins, "start-image-manager")
            env = launch.call_args.kwargs["settings"]
            self.assertEqual({key: env[key] for key in settings}, settings)
            self.assertNotIn("NODE_OPTIONS", env)
            runtime.legacy_unit(pins, "prepare-renderer-output")
            self.assertEqual(launch.call_args.args, (tools + "/node", "deploy/scripts/prepare-renderer-output.mjs"))
            self.assertIn(str(release), pins.locks)

    def test_tagged_candidate_probes(self):
        launch = self.capture_launch()
        _, release, _ = self.boot_fixture("node-24.0.0-corepack-0.34.6")
        scripts = release / "deploy/scripts"
        library = self.root / "apt"
        (library / "bin").mkdir(parents=True)
        os.link(self.selected, library / "bin/node")
        self.write(library / "corepack/dist/corepack.js", """
const assert = require('node:assert/strict');
assert.equal(process.argv[2], '--version');
assert.throws(() => require('node:child_process').spawnSync('/usr/bin/id'), /Denied/);
console.log(require('./version.cjs'));
""")
        self.write(library / "corepack/dist/version.cjs", "module.exports='0.34.6';")
        owner = self.write("owner.mjs", """
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import cp from "node:child_process";
// The published verifier collapses spawn, exit and output failures into one
// message. Keep the result intact and report only bounded probe metadata.
const spawn = cp.spawnSync;
cp.spawnSync = (file, args, options) => {
  const result = spawn(file, args, options);
  if (file === "/proc/self/fd/3" && args.at(-1) === "--version") {
    const corepack = args.length > 1;
    const expected = corepack ? "0.34.6" : process.version;
    if (result.error || result.status !== 0 || result.stdout?.trim() !== expected)
      console.error("Tagged probe failure", JSON.stringify({
        corepack, status: result.status, signal: result.signal,
        code: result.error?.code, syscall: result.error?.syscall,
        matches: result.stdout?.trim() === expected,
        stderrBytes: Buffer.byteLength(result.stderr ?? "")
      }));
  }
  return result;
};
const fstat = fs.fstatSync;
fs.fstatSync = (fd, options) => {
  const info = fstat(fd, options);
  if (fs.readlinkSync('/proc/self/fd/' + fd).endsWith('/bin/node')) info.uid = 0;
  return info;
};
syncBuiltinESMExports();
""")
        def check(_, argv, env):
            self.assertEqual(argv[-1], str(scripts / "refresh-host-runtime.mjs"))
            result = self.run_snapshot([*argv[:-1], str(driver)], env, before=owner)
            self.assertEqual(result.returncode, 0, result.stderr[:500] + result.stderr[-1500:])
            self.assertIn("verified candidate", result.stdout)

        launch.side_effect = check
        for version in ("1.7.5", "1.7.6", "1.7.7", "1.7.8"):
            with self.subTest(version=version):
                self.legacy_release(release, version)
                for name in ("refresh-host-runtime.mjs", "host-runtime-generation.mjs"):
                    self.assertEqual((scripts / name).read_text(), predecessor(name, version))
                driver = self.write(scripts / "probe.mjs", f"""
import './refresh-host-runtime.mjs';
import {{stageHostRuntime}} from './host-runtime-generation.mjs';
await stageHostRuntime({{root:'{self.root}/host-runtime', library:'{library}',
  owner:process.getuid(), nodeVersion:process.versions.node, corepackVersion:'0.34.6'}});
console.log('verified candidate');
""")
                runtime.main(["runtime-refresh"])

    def test_predecessor_commands_follow_the_selected_release(self):
        launch = self.capture_launch()
        boot, release, dep = self.boot_fixture()
        for version in ("1.7.2", "1.7.4"):
            self.legacy_release(release, version)
            with self.subTest(version=version), patch.dict(os.environ):
                del os.environ["LATEX_RENDERER_RECOVERY_RELEASE"]
                with self.assertRaisesRegex(ValueError, "queued release"):
                    runtime.main(["host-boot", "finish"])
                launcher = str(self.selected)
                for action in ("auth", "finish"):
                    if action == "finish":
                        os.environ["LATEX_RENDERER_RECOVERY_RELEASE"] = str(release)
                    runtime.main(["host-boot", action])
                    _, argv, env = launch.call_args.args
                    self.assertTrue(argv[1].startswith("--import=data:text/javascript;base64,"))
                    self.assertEqual(argv[:1] + argv[2:], [launcher, str(boot), action, str(release)])
                    self.assertIn("LATEX_RENDERER_MANIFEST_0", env)
                    if action == "finish":
                        self.assertEqual(env["LATEX_RENDERER_RECOVERY_RELEASE"], str(release))

                runtime.main(["check-release", "first"])
                # Publication reserves room for installed policy and bootstrap modules.
                with patch.object(self.host, "sysconf", return_value=192 * 1024):
                    with self.assertRaisesRegex(ValueError, "Recovery manifest exceeds"):
                        runtime.main(["check-release", "first"])
                dep.chmod(0o664)
                for command in (["check-release", "first"], ["host-boot", "auth"]):
                    with self.assertRaisesRegex(ValueError, "sealed root-owned"):
                        runtime.main(command)
                # Only runtime refresh can proceed with the verified scripts alone.
                for flags in ([], ["--recover"]):
                    runtime.main(["runtime-refresh", *flags])
                    _, argv, env = launch.call_args.args
                    self.assertTrue(argv[1].startswith("--import=data:text/javascript;base64,"))
                    self.assertEqual(argv[:1] + argv[2:], [launcher,
                        str(release / "deploy/scripts/refresh-host-runtime.mjs"), *flags])
                    self.assertEqual(env["PATH"], runtime.SYSTEM_PATH)
                dep.chmod(0o644)
        (self.root / "host-runtime/confirmed").unlink()
        (self.root / "local").mkdir()
        (self.root / "host-runtime/bin").mkdir()
        self.selected.rename(self.root / "host-runtime/bin/node")
        alias = self.root / "local/node"
        alias.symlink_to(self.root / "host-runtime/bin/node")
        runtime.main(["runtime-refresh"])
        self.assertEqual(launch.call_args.args[1][0], str(alias.resolve()))
        self.compatible_release(release)
        dep.chmod(0o664)
        for command in (["host-boot", "auth"], ["check-release", "first"]):
            with self.assertRaisesRegex(ValueError, "sealed root-owned"):
                runtime.main(command)
        dep.chmod(0o644)
        runtime.main(["host-boot", "auth"])
        self.assertIn("LATEX_RENDERER_MANIFEST_0", launch.call_args.args[2])

    def test_worker_engine_launch_path(self):
        launch = self.capture_launch()
        boot, release, _ = self.boot_fixture(None)
        self.selected = self.selected.replace(self.root / "local/node")
        self.register_node(self.selected)
        scripts = release / "deploy/scripts"
        sock = self.enterContext(socket.socket(socket.AF_UNIX))
        sock.bind(os.path.relpath(self.root / "docker.sock"))
        # Model ALWAYS_SET_PATH after the transition. Execute the real env
        # and check what reaches the command, including Docker's socket.
        runuser = self.write("runuser", """#!/bin/sh
set -eu
[ "$1 $2 $3" = "-u latex-render-worker --" ]
shift 3
export PATH=/usr/local/bin:/untrusted
exec "$@"
""", 0o755)
        docker = self.write("docker", f"""#!/bin/sh
set -eu
[ "$PATH" = '{runtime.SYSTEM_PATH}' ]
[ "$HOME" = /home/worker ]
[ "$XDG_RUNTIME_DIR" = '{self.root}' ]
[ "$DOCKER_HOST" = 'unix://{self.root}/docker.sock' ]
echo "$1" >> '{self.root}/calls'
echo inventory
""", 0o755)
        host = self.write("worker-host.mjs", f"""
import assert from 'node:assert/strict';
import cp from 'node:child_process';
process.getuid = () => 0;
const {{execFileSync}} = cp;
function capture(file, args, options) {{
  if (file === '/usr/bin/id') return '1234';
  if (file === '/bin/sh') {{
    // Substitute host resources only after the guard verifies the tagged bytes.
    const source = `id() {{ echo 0; }}
getent() {{ echo worker:x:1234:1234::/home/worker:/bin/false; }}
chown() {{ :; }}
ROOTLESS_DOCKER_WAIT_ATTEMPTS=1
` + args[1].replace('/run/user/$worker_uid', '{self.root}')
           .replace(/(?:\\/usr\\/sbin\\/)?runuser -u /g, '{runuser} -u ')
           .replace(/^ +docker /gm, '  {docker} ');
    return execFileSync(file, args.with(1, source), options);
  }}
  assert.equal(file, '/usr/sbin/runuser');
  assert.equal(options.env.PATH, '{runtime.SYSTEM_PATH}');
  assert.deepEqual(args.slice(0, 6), ['-u', 'latex-render-worker', '--', '/usr/bin/env', '-i',
                                    'PATH={runtime.SYSTEM_PATH}']);
  assert.deepEqual(args.filter(arg => arg.startsWith('PATH=')), ['PATH={runtime.SYSTEM_PATH}']);
  const index = args.findIndex(arg => ['/usr/bin/docker', '/usr/bin/systemctl'].includes(arg));
  const path = execFileSync('{runuser}', [...args.slice(0, index), '/usr/bin/printenv', 'PATH']);
  assert.equal(path.toString().trim(), '{runtime.SYSTEM_PATH}');
  return args.slice(index);
}}
cp.execFileSync = cp.spawnSync = capture;
cp.ChildProcess.prototype.spawn = function(options) {{
  this.target = capture(options.file, options.args.slice(1), options);
}};
process.execve = (file, args, env) => capture(file, args.slice(1), {{env}});
""")
        boot.write_text(f"""
import assert from 'node:assert/strict';
import {{execFileSync, spawn, spawnSync}} from 'node:child_process';
import {{workerEngineCommand}} from '{scripts}/on-demand-engine.mjs';
for (const [command, ...args] of [
  ['/usr/bin/docker', 'info'],
  ['/usr/bin/systemctl', '--user', 'start', 'docker.service'],
]) assert.deepEqual(workerEngineCommand(command, args), [command, ...args]);
const file = '/usr/sbin/runuser';
const guarded = globalThis[Symbol.for('latex-renderer.runRecovery')];
// Direct prepare-renderer-output probe, Image Manager and worker engine forms.
const docker = ['/usr/bin/docker', '--host', 'unix:///run/user/1234/docker.sock', 'ps', '-a', '--format', '{{{{.Names}}}}'];
for (const prefix of [[], ['/usr/bin/env', 'HOME=/home/worker'], ['/usr/bin/env', '-i'],
                      ['/usr/bin/env', '-i', 'PATH=/usr/local/bin', 'PATH=/untrusted']]) {{
  const args = Object.freeze(['-u', 'latex-render-worker', '--', ...prefix, ...docker]);
  assert.deepEqual(execFileSync(file, args), docker);
  assert.deepEqual(spawnSync(file, args), docker);
  assert.deepEqual(spawn(file, args).target, docker);
  if (guarded) assert.deepEqual(process.execve(file, [file, ...args], {{}}), docker);
}}
const shell = (...args) => {{
  const options = {{env: {{TMPDIR: '{self.root}/restore'}}}};
  return guarded ? guarded(args, options, '/bin/sh') : execFileSync('/bin/sh', args, options);
}};
shell('{scripts}/wait-rootless-docker.sh');
const restore = () => shell('{scripts}/restore-managed-runtime.sh', '--check-initial-image', 'sha256:' + 'a'.repeat(64));
if (process.env.FIXTURE_VERSION === '1.7.2') assert.throws(restore, /Denied recovery/);
else restore();
""")

        def check_snapshot(_, argv, env):
            env["FIXTURE_VERSION"] = version
            result = self.run_snapshot(argv, env, before=host)
            self.assertEqual(result.returncode, 0, result.stderr[-1500:])
            expected = ["info"] if version == "1.7.2" else ["info", "image", "run", "run"]
            self.assertEqual((self.root / "calls").read_text().splitlines(), expected)

        launch.side_effect = check_snapshot
        for version in ("HEAD", "1.7.2", "1.7.4", "1.7.5", "1.7.6", "1.7.7", "1.7.8"):
            with self.subTest(version=version):
                self.write("calls")
                if version == "HEAD":
                    for name in ("on-demand-engine", "runtime-mode", "environment", "is-main-module"):
                        shutil.copyfile(SCRIPTS / (name + ".mjs"), scripts / (name + ".mjs"))
                    for name in ("wait-rootless-docker.sh", "restore-managed-runtime.sh"):
                        shutil.copyfile(SCRIPTS / name, scripts / name)
                else:
                    self.legacy_release(release, version)
                runtime.main(["host-boot", "auth"])

    def installed_boot(self, boot):
        self.write(boot.parent / "mutation-lock.mjs", (SCRIPTS / "mutation-lock.mjs").read_text())
        boot.write_text((SCRIPTS / boot.name).read_text()
                        .replace("/opt/latex-renderer", str(self.root))
                        .replace(r"\/opt\/latex-renderer", re.escape(str(self.root)).replace("/", r"\/"))
                        .replace("/etc/latex-renderer", str(self.root / "etc"))
                        .replace("/usr/local/libexec", str(self.root / "libexec"))
                        .replace("process.getuid() !== 0", f"process.getuid() !== {os.getuid()}")
                        .replace("info.uid !== 0 ||", f"info.uid !== {os.getuid()} ||"))

    def test_interrupted_boot_publication_with_previous_shell(self):
        boot, _, _ = self.boot_fixture()
        self.installed_boot(boot)
        shell = predecessor("host-mutation-policy.mjs").split("const bootLauncher = `")[1].split("`;")[0]
        launcher = self.write(boot.with_suffix(".sh"), shell.replace("${policyRoot}", str(boot.parent))
                              .replace("/opt/latex-renderer", str(self.root)))
        self.write("libexec/privileged-runtime.py", """
import sys
assert sys.flags.isolated and sys.flags.no_site and sys.flags.dont_write_bytecode
print(*sys.argv[1:])
""")
        result = subprocess.check_output(["/bin/sh", launcher, "auth"], text=True, timeout=10)
        self.assertEqual(result.strip(), "host-boot auth")

    def predecessor_host(self):
        launch = self.capture_launch()
        boot, release, _ = self.boot_fixture()
        self.installed_boot(boot)
        current = self.root / "current"
        other = self.root / "releases/other"
        other.mkdir()
        del os.environ["LATEX_RENDERER_RECOVERY_RELEASE"]

        def switch_and_run(_, argv, env):
            # The other release has no socket marker or executable descendants.
            current.unlink()
            current.symlink_to(other)
            result = subprocess.run([self.selected, *argv[1:]], cwd="/", env=env,
                                    capture_output=True, text=True, timeout=10)
            self.assertEqual(result.returncode, 0, result.stderr)

        launch.side_effect = switch_and_run
        # Make refresh roll back an active trial with an Update Manager PID.
        host = self.root / "host-runtime"
        (host / "bin").mkdir()
        (host / "bin/node").symlink_to(self.selected)
        (self.root / "local").mkdir()
        (self.root / "local/node").symlink_to(host / "active/bin/node")
        (self.root / "local/corepack").symlink_to(host / "active/corepack/dist/corepack.js")
        self.write("systemctl", """#!/bin/sh
case "$2" in
  --property=Id) echo Id=latex-renderer-update-manager.service; echo MainPID=$PPID ;;
  --value) echo "$PPID" ;;
esac
""", 0o755)
        self.write("getent", f"#!/bin/sh\necho latex-renderer:x:{os.getgid()}:\n", 0o755)
        systemd_run = self.write("systemd-run", f"""#!/bin/sh
if [ "$1" = --pipe ]; then
  while [ "$#" -gt 0 ] && [ "$1" != /usr/bin/env ]; do shift; done
  [ "$#" -gt 0 ] || exit 1
  exec "$@"
fi
printf '%s\\n' "$@" > '{self.root}/queued'
""", 0o755)
        dispatch = (runtime.RECOVERY_DISPATCH
                    .replace("const localNode = '/usr/local/bin/node'", f"const localNode = '{self.root}/local/node'")
                    .replace("/usr/bin/systemd-run", str(systemd_run))
                    .replace("/usr/bin/systemctl", str(self.root / "systemctl"))
                    .replace("/usr/bin/getent", str(self.root / "getent"))
                    .replace("/usr/bin/dpkg-query", "/usr/bin/false")
                    .replace("/run/latex-renderer/mutation.lock", str(self.root / "mutation.lock")))
        self.enterContext(patch.object(runtime, "RECOVERY_DISPATCH", dispatch))
        self.enterContext(patch.dict(runtime.PREDECESSORS))
        self.write("mutation.lock", mode=0o660)
        self.write("mutation/mutation.lock", mode=0o440).parent.chmod(0o750)
        self.write("etc/renderer.env", "RENDERER_RUNTIME_MODE=compact\nWORKER_IDLE_ENABLED=true\n")
        self.write("etc/authentication-transaction/journal.json")
        return release

    def prepare_predecessor(self, release, version, *, real_transaction=False):
        self.legacy_release(release, version)
        scripts = release / "deploy/scripts"
        # Rebase host resources, retaining the released boot, auth, HTTP
        # activation, queue and refresh code (including all current lookups).
        for name in ("configure-authentication", "server-setup-recovery", "host-mutation-boot", "setup-runtime-recovery",
                     "refresh-host-runtime", "http-services", "setup-recovery-activation", "inherited-mutation-lock",
                     "mutation-lock", "updater-transport"):
            path = scripts / (name + ".mjs")
            if path.exists():
                path.write_text(path.read_text()
                                .replace("/opt/latex-renderer", str(self.root))
                                .replace(r"\/opt\/latex-renderer", re.escape(str(self.root)).replace("/", r"\/"))
                                .replace("/etc/latex-renderer/", str(self.root / "etc") + "/")
                                .replace("/run/latex-renderer-mutation", str(self.root / "mutation"))
                                .replace("HOST_MUTATION_DIRECTORY, 0", f"HOST_MUTATION_DIRECTORY, {os.getuid()}")
                                .replace('/updater", 0)', f'/updater", {os.getuid()})')
                                .replace("/usr/local/bin/", str(self.root / "local") + "/")
                                .replace("/usr/bin/systemctl", str(self.root / "systemctl"))
                                .replace("/usr/bin/getent", str(self.root / "getent"))
                                .replace("/usr/bin/systemd-run", str(self.root / "systemd-run"))
                                .replace("/usr/bin/dpkg-query", "/usr/bin/false")
                                .replace("/run/latex-renderer/mutation.lock", str(self.root / "mutation.lock"))
                                .replace('"/var/lib/latex-renderer/renderer.sqlite3"', "null")
                                .replace("process.geteuid?.() !== 0", f"process.geteuid?.() !== {os.getuid()}")
                                .replace("process.getuid() !== 0", f"process.getuid() !== {os.getuid()}")
                                .replace(".uid !== 0", f".uid !== {os.getuid()}")
                                .replace(".uid === 0", f".uid === {os.getuid()}"))
        self.write(scripts / "server-setup-prepare.mjs", "export async function prepareServerSetupMutationLock() {}")
        if real_transaction:
            auth = scripts / "configure-authentication.mjs"
            auth.write_text(re.sub(r'("/[^"]+/authentication-transaction",)\s*(?:0,)?',
                                   rf"\1 {os.getuid()}, ", auth.read_text()))
            return scripts
        # Drive the real host callbacks without a production credential store.
        (scripts / "authentication-change.mjs").rename(scripts / "change.mjs")
        self.write(scripts / "authentication-change.mjs", """
export * from './change.mjs';
export class AuthenticationChangeStore { async journal() { return { format: 1 }; } }
export async function recoverAuthenticationChange(store, host, beforeStart) {
  host.prepareServices(['latex-renderer-web.service']);
  if (beforeStart) host.queueRecoveryActivation?.();
}
""")
        return scripts

    def trust_rebased_scripts(self, release, version):
        # Only for fixtures which rebase host resources. Unmodified archives
        # exercise the production pins in test_predecessor_commands_*.
        tree = runtime.check_code_tree(str(release / "deploy/scripts"))
        runtime.PREDECESSORS[version] = (runtime.predecessor_digest(str(release), tree.digests),
                                         runtime.PREDECESSORS[version][1])

    def test_legacy_requires_tagged_content_and_bootstrap(self):
        launch = self.capture_launch()
        _, release, _ = self.boot_fixture()
        for version in ("1.7.2", "1.7.4"):
            self.legacy_release(release, version)
            metadata = release / ".latex-renderer-release.json"
            for other in ("1.7.1", "1.7.3", version + "-rc.1", "1.7.4" if version == "1.7.2" else "1.7.2"):
                metadata.write_text(json.dumps({"version": other}))
                with self.assertRaisesRegex(ValueError, "verified published predecessor"):
                    runtime.main(["runtime-refresh"])
            metadata.write_text(json.dumps({"version": version}))
            for entry, command in (
                (release / "deploy/scripts/http-services.mjs", ["host-boot", "auth"]),
                (release / "deploy/scripts/wait-update-manager-socket.sh", ["runtime-refresh"]),
                (release / "deploy/scripts/refresh-host-runtime.mjs", ["check-release", "first"]),
                (release / "packages/server-setup-core/src/index.mjs", ["host-boot", "auth"]),
                (release / "packages/server-setup-core/src/index.mjs", ["check-release", "first"]),
                (release / "deploy/lan-https/cli.mjs", ["check-release", "first"]),
                (self.root / "updater/bootstrap-v1/updater-slots.mjs", ["host-boot", "auth"]),
            ):
                original = entry.read_bytes()
                entry.write_bytes(original + b"\n")
                with self.subTest(version=version, entry=entry), self.assertRaisesRegex(
                    ValueError, "predecessor|bootstrap-v1"
                ):
                    runtime.main(command)
                entry.write_bytes(original)
        launch.assert_not_called()

    def test_publication_binds_the_predecessor_version_to_the_full_release(self):
        _, release, _ = self.boot_fixture()
        self.legacy_release(release, "1.7.4")
        select = runtime.predecessor_metadata

        def switch_version(path, tree):
            selected = select(path, tree)
            (release / ".latex-renderer-release.json").write_text('{"version":"1.7.2"}')
            return selected

        with patch.object(runtime, "predecessor_metadata", side_effect=switch_version):
            with self.assertRaisesRegex(ValueError, "predecessor metadata changed"):
                runtime.main(["check-release", "first"])

    def test_legacy_denies_unexpected_launches(self):
        launch = self.capture_launch()
        boot, release, _ = self.boot_fixture()
        self.legacy_release(release, "1.7.4")
        (self.root / "alternate").symlink_to(self.selected)
        boot.write_text(f"""
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import {{renameSync}} from 'node:fs';
const node = '/usr/local/bin/node';
const script = '{release}/deploy/scripts/updater-transport.mjs';
for (const attempt of [
  () => cp.exec('true'), () => cp.execSync('true'),
  () => cp.fork(script, ['check']),
  () => cp.execFile(node, [script, 'check']),
  () => cp.spawn('/bin/sh', ['-c','true']),
  () => cp.spawn('/bin/sh', ['{release}/deploy/scripts/smoke-test-renderer-basic.sh', 'runtime']),
  () => cp.spawn('/usr/local/bin/gh', ['attestation', 'verify'], {{cwd:'{self.root}'}}),
  () => cp.spawnSync(node, [script, 'check']),
  () => cp.execFileSync(node, [script, 'resume']),
  () => cp.execFileSync(node, [script, 'check'], {{shell:true}}),
  () => cp.execFileSync('/usr/bin/id', ['-u'], {{cwd:'{self.root}/local'}}),
  () => cp.execFileSync('/usr/bin/chattr', ['-p','7','+P','.']),
  () => cp.spawn('/usr/bin/id', ['-u'], {{cwd:'{self.root}/local'}}),
  () => cp.execFileSync(node, [script, 'check'], {{argv0:'other'}}),
  () => cp.execFileSync('/bin/sh', ['-c','true']),
  () => cp.execFileSync('/usr/bin/systemd-run', ['--pipe','/bin/sh']),
  () => cp.execFileSync('/usr/bin/env', [node, script, 'check']),
  () => cp.execFileSync('/usr/bin/../bin/node', [script, 'check']),
  () => cp.execFileSync('./node', [script, 'check']),
  () => cp.execFileSync('{self.root}/alternate', [script, 'check']),
  () => cp.execFileSync(process.execPath, ['-e', 'process.exit()']),
  () => process.execve('/bin/false', ['/bin/false'], {{}}),
]) assert.throws(attempt, /Denied/);
renameSync(process.execPath, process.execPath + '.old');
renameSync('{self.root}/replacement', process.execPath);
assert.throws(() => cp.execFileSync(node, [script, 'check']), /generation changed/);
""")
        self.write("replacement", mode=0o755)

        def check_snapshot(_, argv, env):
            self.host.fchdir.assert_called_once()
            result = self.run_snapshot(argv, env)
            self.assertEqual(result.returncode, 0, result.stderr[:1000])

        launch.side_effect = check_snapshot
        runtime.main(["host-boot", "auth"])

    def updater_slot(self):
        files = {}
        for name in ("update-manager.mjs", "update-manager-helper.mjs", "updater-socket-v1.mjs"):
            files["deploy/scripts/" + name] = predecessor(name)
        envelope = json.dumps({
            "schemaVersion": 1, "requiredNodeMajor": 24, "version": "1.7.4", "commit": "a" * 40,
            "files": {name: {"sha256": hashlib.sha256(content.encode()).hexdigest(), "bytes": len(content.encode())}
                      for name, content in files.items()},
        })
        slot = hashlib.sha256(envelope.encode()).hexdigest()
        for name, content in files.items():
            self.write(f"updater/slots/{slot}/{name}", content)
        self.write(f"updater/slots/{slot}/envelope.json", envelope)
        self.write("updater/state.json", json.dumps({"schemaVersion": 1, "current": slot, "candidate": None,
                                                     "previous": None, "pending": None}))

    def test_predecessor_descendants_follow_selected_generation(self):
        release = self.predecessor_host()
        current = self.root / "current"
        host = self.root / "host-runtime"
        marker = self.root / "launched"
        queued = self.root / "queued"
        self.updater_slot()
        listener = self.enterContext(socket.socket(socket.AF_UNIX))
        # Use a short bind name even when TMPDIR is deep in the worktree.
        fd = os.open(self.root, os.O_DIRECTORY)
        try:
            listener.bind(f"/proc/self/fd/{fd}/update-manager.sock")
        finally:
            os.close(fd)
        alias = self.root / "local/node"
        alias.parent.chmod(0o777)
        self.write("local/systemctl", "#!/bin/sh\nexit 42\n", 0o755)
        for version in ("1.7.2", "1.7.4"):
            alias.unlink()
            alias.symlink_to(host / "active/bin/node")
            scripts = self.prepare_predecessor(release, version)
            wait = scripts / "wait-update-manager-socket.sh"
            wait.write_text(f"""
systemctl() {{
  [ "$PATH" = '{runtime.SYSTEM_PATH}' ] && [ "$PWD" = / ] || return 1
  echo "$0" > '{marker}'
}}
""" + wait.read_text().replace("/run/latex-renderer/", str(self.root) + "/"))
            transport = scripts / "updater-transport.mjs"
            with transport.open("a") as output:
                output.write(f"""
import {{writeFileSync}} from 'node:fs';
import assert from 'node:assert/strict';
assert.equal(process.execPath, '{self.selected}');
assert.equal(process.cwd(), '/');
assert.equal(process.env.PATH, '{runtime.SYSTEM_PATH}');
writeFileSync('{marker}', import.meta.filename + ' ' + process.argv[2]);
""")
            self.trust_rebased_scripts(release, version)
            for flags in ([], ["--recover"]):
                with self.subTest(version=version, action="refresh", flags=flags):
                    (host / "active").unlink(missing_ok=True)
                    (host / "active").symlink_to(".")
                    current.unlink()
                    current.symlink_to(release)
                    runtime.main(["runtime-refresh", *flags])
                    self.assertEqual((host / "active").resolve(), (host / "confirmed").resolve())
                    if flags:
                        self.assertFalse(marker.exists())  # Boot rollback skips service restarts.
                    else:
                        self.assertEqual(marker.read_text().strip(), str(scripts / "wait-update-manager-socket.sh"))
                        marker.unlink()

            with self.subTest(version=version, action="auth"):
                current.unlink()
                current.symlink_to(release)
                alias.unlink()
                self.write(alias, "#!/bin/sh\nexit 42\n", 0o755)
                runtime.main(["host-boot", "auth"])
                transport = str(scripts / "updater-transport.mjs") + " check"
                self.assertEqual(marker.read_text(), transport)
                marker.unlink()
                if version == "1.7.4":
                    args = queued.read_text().splitlines()
                    self.assertNotIn(str(current), " ".join(args))
                    self.assertEqual(args[-7:], ["/usr/bin/python3", "-I", "-B", "-S",
                                                 str(self.root / "libexec/privileged-runtime.py"), "host-boot", "finish"])
                    key = "--setenv=LATEX_RENDERER_RECOVERY_RELEASE="
                    selected, = [arg[len(key):] for arg in args if arg.startswith(key)]
                    self.assertEqual(selected, str(release))
                    with patch.dict(os.environ, LATEX_RENDERER_RECOVERY_RELEASE=selected):
                        runtime.main(["host-boot", "finish"])
                    self.assertEqual(marker.read_text(), transport)


    def test_predecessor_authentication_lock_contention(self):
        release = self.predecessor_host()
        boot = self.root / "updater/host-mutation-v1/host-mutation-boot.mjs"
        journal = self.root / "etc/authentication-transaction/journal.json"
        journal.parent.chmod(0o700)
        before = ("DEPLOYMENT_MODE=standalone\nAUTH_MODE=password\nPUBLIC_ORIGIN=https://renderer.example.test\n"
                  "RENDERER_PUBLIC_URL=https://renderer.example.test\n")
        after = before + "# pending\n"
        boot.write_text(f"""
import assert from 'node:assert/strict';
import {{execFileSync}} from 'node:child_process';
const recover = () => execFileSync(process.execPath, [
  '{release}/deploy/scripts/configure-authentication.mjs', '--recover-before-start',
], {{stdio:'pipe'}});
if (process.argv[2] === 'auth') {{
  recover(); // A deployment can hold the lock on a journal-free boot.
}} else {{
  assert.throws(recover, error => error.stderr.toString().includes('phase=mutation-lock'));
}}
""")
        for version in ("1.7.2", "1.7.4"):
            self.prepare_predecessor(release, version, real_transaction=True)
            self.trust_rebased_scripts(release, version)
            environment = self.write("etc/renderer.env", after, 0o640)
            lock = self.root / ("mutation.lock" if version == "1.7.2" else "mutation/mutation.lock")
            current = self.root / "current"

            def recover(action):
                current.unlink()
                current.symlink_to(release)
                with patch.dict(os.environ, LATEX_RENDERER_RECOVERY_RELEASE=str(release)):
                    runtime.main(["host-boot", action])

            with self.subTest(version=version):
                journal.unlink(missing_ok=True)
                with lock.open() as owner:
                    fcntl.flock(owner, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    recover("auth")
                    self.write(journal, json.dumps({"format": 1, "phase": "pending",
                                                    "before": before, "after": after}), 0o600)
                    recover("finish")
                    self.assertEqual(environment.read_text(), after)
                recover("auth")
                self.assertEqual(environment.read_text(), before)
                if version == "1.7.2":
                    self.assertFalse(journal.exists())
                else:
                    self.assertEqual(json.loads(journal.read_text())["phase"], "restoring-activation")

    def test_predecessor_transient_runtime_and_ingress_queue(self):
        release = self.predecessor_host()
        scripts = self.prepare_predecessor(release, "1.7.4")
        (self.root / "host-runtime/active").symlink_to(self.selected.parents[1].name)
        self.write(scripts / "wait-rootless-docker.sh", "exit 0\n")
        restore = scripts / "restore-managed-runtime.sh"
        restore.write_text(f"""
id() {{ echo 0; }}
getent() {{ echo user; }}
chown() {{ :; }}
TMPDIR='{self.root}/restore'
IMAGE_MANAGER_STATE_ROOT='{self.root}/state'
RENDERER_ENV_FILE='{self.root}/renderer.env'
RENDERER_ENVIRONMENT_ROOT='{self.root}/environment'
export IMAGE_MANAGER_TOKEN_FILE='{self.root}/token'
""" + restore.read_text())
        image = "sha256:" + "a" * 64
        self.write("renderer.env", f"RENDERER_IMAGE={image}\n")
        self.write("token", "x" * 32)
        self.write("state/state.json", json.dumps({"current": {"legacy": True, "runtimeImageId": image}}))
        self.assertEqual((scripts / "image-manager.mjs").read_text(), predecessor("image-manager.mjs"))
        # Model host identity, ownership and image inspection below the dispatch
        # checks. The released manager itself must reach the inventory denial.
        host = f"""
import assert from 'node:assert/strict';
import {{writeFileSync}} from 'node:fs';
if (process.argv[1] === '{scripts}/image-manager.mjs') {{
  assert.equal(process.execPath, '{self.selected}');
  assert.equal(process.argv0, '/proc/self/fd/3');
  assert.deepEqual(process.argv.slice(2), ['--restore-runtime', '--cold']);
  assert.equal(process.env.PATH, '{runtime.SYSTEM_PATH}');
  assert.equal(process.env.IMAGE_MANAGER_REPO_ROOT, '{release}');
  process.geteuid = () => 0;
  process.setgid = () => {{}};
  fs.chown = async () => {{}};
  const {{lstat}} = fs;
  fs.lstat = name => lstat(name === '/etc/latex-renderer/docker-build-proxies.json' ? '{self.root}/token' : name);
  const spawn = childProcess.ChildProcess.prototype.spawn;
  childProcess.ChildProcess.prototype.spawn = function(options) {{
    let output;
    if (options.file === '/usr/bin/id') output = '1234';
    else if (options.file === '/usr/bin/getent') output = 'worker:x:1234:1234::{self.root}/worker:/bin/false';
    else {{
      assert.equal(options.file, '/usr/sbin/runuser');
      assert.deepEqual(options.args.slice(-5), ['image', 'inspect', '{image}', '--format', '{{{{json .}}}}']);
      output = JSON.stringify({{Id: '{image}'}});
    }}
    return spawn.call(this, {{...options, file: '/usr/bin/printf', args: ['printf', '%s', output]}});
  }};
  Error.stackTraceLimit = 30;
  process.on('uncaughtExceptionMonitor', error => {{
    writeFileSync('{self.root}/failure', error.stack.split('\\n').filter(line => !line.includes('data:')).join('\\n'));
  }});
}}
"""
        dispatch = runtime.RECOVERY_DISPATCH.replace(str(self.root / "getent"), "/usr/bin/getent")
        self.enterContext(patch.object(runtime, "RECOVERY_DISPATCH", host + dispatch))
        self.trust_rebased_scripts(release, "1.7.4")
        self.install_transient_guard()
        # Exercise the released transient helper independently of installation
        # journal compatibility. It clears its environment before spawning sh.
        self.write("updater/host-mutation-v1/host-mutation-boot.mjs", f"""
import assert from 'node:assert/strict';
import {{execFileSync}} from 'node:child_process';
import {{realpath}} from 'node:fs/promises';
import {{setupRuntimeRecoveryArgs}} from '{scripts}/setup-runtime-recovery.mjs';
import {{queueSetupRecoveryActivation}} from '{scripts}/setup-recovery-activation.mjs';
const source = await realpath('{self.root}/current');
assert.throws(() => execFileSync('{self.root}/systemd-run',
  setupRuntimeRecoveryArgs(source, 1234, 'classic', 'restore')), error => error.status === 1);
queueSetupRecoveryActivation('ingress');
""")
        runtime.main(["host-boot", "auth"])
        failure = (self.root / "failure").read_text()
        self.assertIn("Denied recovery executable or arguments", failure)
        self.assertIn(f"collectInventory ({scripts.as_uri()}/image-manager.mjs:", failure)
        self.assertFalse(list((self.root / "environment").iterdir()))
        args = (self.root / "queued").read_text().splitlines()
        self.assertIn("--setenv=LATEX_RENDERER_RECOVERY_RELEASE=" + str(release), args)
        self.assertEqual(args[-2:], ["host-boot", "finish"])

    def test_predecessor_recovery_requires_sealed_setup_modules(self):
        launch = self.capture_launch()
        _, release, _ = self.boot_fixture()
        for version in ("1.7.2", "1.7.4"):
            self.legacy_release(release, version)
            core = release / "packages/server-setup-core/src"
            for action in ("auth", "finish"):
                with self.subTest(version=version, action=action):
                    runtime.main(["host-boot", action])
                    launch.assert_called_once()
                    launch.reset_mock()
                    for module in (core / "index.mjs", core / "setup-session.mjs"):
                        module.chmod(0o664)
                        with self.assertRaisesRegex(ValueError, re.escape(str(module))):
                            runtime.main(["host-boot", action])
                        launch.assert_not_called()
                        module.chmod(0o644)

    def test_published_protocol_two_interfaces(self):
        launch = self.capture_launch()
        boot, release, _ = self.boot_fixture(None)
        scripts = release / "deploy/scripts"
        local = self.root / "local/node"
        local.unlink()
        self.selected.rename(local)
        self.register_node(local)
        self.selected = local
        (self.root / "host-runtime").rename(self.root / "removed")
        gh = self.write("gh", f"""#!/bin/sh
set -eu
case "$*" in
  --version)
    [ "$PWD" = "$HOME" ]
    [ ! -e '{self.root}/fail-version' ]
    echo "$HOME" >> '{self.root}/homes'
    echo 'gh version 2.98.0' ;;
  'attestation verify --help')
    [ "$PWD" = "$HOME" ]
    [ -d "$GH_CONFIG_DIR" ]
    [ ! -e '{self.root}/fail-help' ] ;;
  'attestation verify fixture')
    [ "$HOME" = '{self.root}/gh-home' ]
    echo verified >> '{self.root}/verified'
    printf verified ;;
  *) exit 1 ;;
esac
""", 0o755)
        self.write("receipt", hashlib.md5(gh.read_bytes()).hexdigest() + "  usr/bin/gh\n")
        # Supply the distro package and receipt at the filesystem boundary.
        # Leave the tagged caller, resolver, probes and restore bytes intact.
        host = self.write("host.mjs", f"""
import fs from 'node:fs/promises';
import cp from 'node:child_process';
import {{syncBuiltinESMExports}} from 'node:module';
import {{realpathSync}} from 'node:fs';
process.env.TMPDIR = '{self.root}';
globalThis.candidates = [];
const {{open, lstat}} = fs;
function resource(path) {{
  if (!path.startsWith('/proc/self/fd/')) return path;
  const parent = realpathSync(path.slice(0, path.lastIndexOf('/')));
  const target = parent + path.slice(path.lastIndexOf('/'));
  if (target === '/usr/bin/gh') return '{gh}';
  if (target === '/usr/local/bin/gh') return '{self.root}/absent';
  if (target === '/var/lib/dpkg/info/gh.md5sums') return '{self.root}/receipt';
  return path;
}}
const owned = info => typeof info.uid === "bigint" ? Object.assign(info, {{uid: 0n}}) : info;
fs.lstat = async (path, options) => owned(await lstat(resource(path), options));
fs.open = async (path, ...rest) => {{
  const target = resource(path);
  const file = await open(target, ...rest);
  if (target === '{gh}') globalThis.candidates.push(file);
  const stat = file.stat.bind(file);
  file.stat = async options => owned(await stat(options));
  return file;
}};
const {{execFileSync}} = cp;
cp.execFileSync = (file, args, options) => {{
  if (file === '/bin/sh')
    args[1] = 'id() {{ echo 0; }}; getent() {{ echo user; }}; chown() {{ :; }}\\n' + args[1];
  return execFileSync(file, args, options);
}};
syncBuiltinESMExports();
""")
        restore = f"""
import assert from 'node:assert/strict';
const run = globalThis[Symbol.for('latex-renderer.runRecovery')];
const restore = () => run(['{scripts}/restore-managed-runtime.sh', '--cold'], {{
  env: {{IMAGE_MANAGER_REPO_ROOT: '{release}', TMPDIR: '{self.root}/restore', PATH: '/usr/local/bin:/usr/bin:/bin'}},
}}, '/bin/sh');
"""
        boot.write_text(restore + f"""
import fs from 'node:fs/promises';
import {{runCapture}} from '{scripts}/command-output.mjs';
const options = {{env: {{HOME:'{self.root}/gh-home', PATH:'/usr/bin:/bin'}}}};
const verify = () => runCapture('/usr/local/bin/gh', ['attestation','verify','fixture'], options);
function checkClosed(count) {{
  const candidates = globalThis.candidates.splice(0);
  assert.equal(candidates.length, count);
  assert(candidates.every(file => file.fd === -1));
}}
const probes = async () => (await fs.readdir('{self.root}')).filter(name => name.startsWith('gh-probe-'));
await fs.writeFile('{self.root}/homes', '');
await fs.writeFile('{self.root}/verified', '');
assert.deepEqual(await Promise.all([verify(), verify()]), ['verified', 'verified']);
const homes = (await fs.readFile('{self.root}/homes', 'utf8')).trim().split('\\n');
assert.equal(homes.length, 2);
assert.equal(new Set(homes).size, 2);
assert.deepEqual(await probes(), []);
checkClosed(2);
for (const [name, reason] of [['version', /version requirement/], ['help', /attestation capability/]]) {{
  const marker = '{self.root}/fail-' + name;
  await fs.writeFile(marker, '');
  await assert.rejects(verify(), reason);
  await fs.unlink(marker);
  assert.deepEqual(await probes(), []);
  checkClosed(1);
}}
const {{rm}} = fs;
fs.rm = async () => {{ throw new Error('probe cleanup failed'); }};
try {{ await assert.rejects(verify(), /probe cleanup failed/); }}
finally {{ fs.rm = rm; }}
checkClosed(1);
const remaining = await probes();
assert.equal(remaining.length, 1);
await rm('{self.root}/' + remaining[0], {{recursive:true}});
assert.equal(await fs.readFile('{self.root}/verified', 'utf8'), 'verified\\nverified\\n');
assert.match(restore().toString(), /Restored managed TeX runtime: restored/);
""")
        manager = f"""
import assert from 'node:assert/strict';
assert(globalThis[Symbol.for('latex-renderer.runRecovery')]);
assert.equal(process.execPath, '{local}');
assert.equal(process.env.PATH, '{runtime.SYSTEM_PATH}');
assert.equal(process.cwd(), '/');
assert.equal(process.argv0, '/proc/self/fd/3');
assert.deepEqual(process.argv.slice(2), ['--restore-runtime', '--cold']);
console.log('restored');
"""

        def check_snapshot(_, argv, env):
            result = self.run_snapshot(argv, env, before=host)
            self.assertEqual(result.returncode, 0, result.stderr[:1000])
            self.assertFalse(list(self.root.glob("gh-probe-*")))

        launch.side_effect = check_snapshot
        for version in ("1.7.5", "1.7.6", "1.7.7", "1.7.8"):
            with self.subTest(version=version):
                self.extract_predecessor(release, version)
                self.write(release / ".latex-renderer-release.json", json.dumps({"version": version}))
                for name in ("command-output.mjs", "github-cli.mjs", "restore-managed-runtime.sh"):
                    self.assertEqual((scripts / name).read_text(), predecessor(name, version))
                self.write(scripts / "image-manager.mjs", manager)
                runtime.main(["host-boot", "auth"])

        # Even a sealed, otherwise identical script must not receive the
        # descriptor adaptation reserved for the exact published digest.
        script = scripts / "restore-managed-runtime.sh"
        script.write_text(script.read_text() + "\n# modified\n")
        boot.write_text(restore + "assert.throws(restore, error => error.status === 64);")
        runtime.main(["host-boot", "auth"])


class LegacyUnit(RuntimeFixture):
    def setUp(self):
        super().setUp()
        _, self.release, self.dependency = self.boot_fixture()
        self.enterContext(patch.dict(os.environ, LATEX_RENDERER_TOOL_GENERATION=str(self.selected.parent)))

    def test_commands_without_work_do_not_read_the_release(self):
        (self.root / "current").unlink()
        with (patch.object(runtime, "check_code_tree") as check, patch.object(runtime, "_run_node") as launch,
              patch.object(runtime, "exec_shell") as shell, runtime.GenerationPins() as pins):
            for command, mode in (("wait-rootless-docker", "compact"), ("restore-managed-runtime", "compact"),
                                  ("idle-container-engine", "classic"), ("idle-container-engine", None)):
                with self.subTest(command=command, mode=mode), patch.dict(os.environ):
                    os.environ.pop("RENDERER_RUNTIME_MODE", None)
                    if mode:
                        os.environ["RENDERER_RUNTIME_MODE"] = mode
                    runtime.legacy_unit(pins, command)
                    # The installed policy is still required.
                    del os.environ["LATEX_RENDERER_TOOL_GENERATION"]
                    with self.assertRaisesRegex(ValueError, "installed legacy unit policy"):
                        runtime.legacy_unit(pins, command)
            check.assert_not_called()
            launch.assert_not_called()
            shell.assert_not_called()
            self.assertEqual(pins.locks, {})

    def test_commands_with_work_still_check_the_release(self):
        for name in ("wait-rootless-docker", "restore-managed-runtime", "wait-image-manager-http"):
            self.write(self.release / f"deploy/scripts/{name}.sh", (SCRIPTS / f"{name}.sh").read_text())
        self.write(self.release / "deploy/scripts/security-advisories.mjs")
        with (patch.object(runtime, "check_recovery_release", wraps=runtime.check_recovery_release) as check,
              patch.object(runtime, "_run_node") as launch, patch.object(runtime, "exec_shell") as shell,
              runtime.GenerationPins() as pins):
            for command, mode, start in (
                ("wait-rootless-docker", "classic", shell), ("restore-managed-runtime", "classic", shell),
                ("wait-image-manager-http", "compact", shell), ("idle-container-engine", "compact", launch),
                ("idle-container-engine", "other", launch), ("start-image-manager", "compact", launch),
            ):
                with self.subTest(command=command, mode=mode), patch.dict(os.environ, RENDERER_RUNTIME_MODE=mode):
                    check.reset_mock()
                    start.reset_mock()
                    runtime.legacy_unit(pins, command)
                    check.assert_called_once()
                    start.assert_called_once()
            with self.assertRaisesRegex(ValueError, "supported legacy unit command"):
                runtime.legacy_unit(pins, "other")


class CheckedFiles(RuntimeFixture):
    """Digests which a later start of a periodic unit can reuse."""

    def setUp(self):
        super().setUp()
        _, self.release, self.dependency = self.boot_fixture()
        self.write(self.release / "deploy/scripts/idle-container-engine.mjs", "console.log('started');")
        files = {name: self.write("stage/" + name, name, 0o755).read_bytes() for name in ("gh", "corepack")}
        files["node"] = self.selected.read_bytes()
        digests = {name: hashlib.sha256(data).hexdigest() for name, data in files.items()}
        identity = hashlib.sha256((json.dumps(digests, sort_keys=True, separators=(",", ":")) + "\n").encode()).hexdigest()
        self.tools = self.root / "legacy-tools" / identity
        self.tools.mkdir(parents=True)
        for name, data in files.items():
            (self.tools / name).write_bytes(data)
            (self.tools / name).chmod(0o755)
        self.write("libexec/privileged-runtime.py", "guard")
        self.directory = self.root / "checked"
        self.directory.mkdir(mode=0o700)
        self.record = self.directory / "files.json"
        self.enterContext(patch.object(runtime, "CHECKED_FILES", str(self.directory)))
        self.enterContext(patch.dict(os.environ, LATEX_RENDERER_TOOL_GENERATION=str(self.tools),
                                     RENDERER_RUNTIME_MODE="compact"))
        # The private mount of the tools needs a service manager.
        self.enterContext(patch.object(runtime, "check_tool_generation",
                                       functools.partial(runtime.check_tool_generation, mounted=False)))
        self.launch = self.capture_launch()
        self.clock(3600)

    def clock(self, seconds):
        """Move the guard's clock relative to the fixture timestamps."""
        self.enterContext(patch.object(runtime, "time", SimpleNamespace(
            time_ns=lambda: time.time_ns() + seconds * 1_000_000_000, monotonic=time.monotonic, sleep=time.sleep)))

    def start(self, args=("legacy-unit", "idle-container-engine")):
        """Return the files which one start reads completely."""
        digest, files = runtime.sha256, []

        def sha256(fd):
            files.append(os.path.relpath(os.readlink(f"/proc/self/fd/{fd}"), self.root))
            return digest(fd)

        self.launch.reset_mock()
        with patch.object(runtime, "sha256", side_effect=sha256), runtime.GenerationPins() as pins:
            runtime.dispatch(list(args), pins)
        return sorted(path for path in files if path != "libexec/privileged-runtime.py")

    def all_files(self):
        return sorted(str(path.relative_to(self.root)) for root in (self.release, self.tools)
                      for path in root.rglob("*") if path.is_file() and not path.is_symlink())

    def assert_started(self):
        _, argv, env = self.launch.call_args.args
        result = self.run_snapshot(argv, env)
        self.assertEqual((result.returncode, result.stdout), (0, "started\n"), result.stderr)

    def test_next_start_reads_no_unchanged_file(self):
        self.assertEqual(self.start(), self.all_files())
        self.assertEqual(stat.S_IMODE(self.record.stat().st_mode), 0o600)
        self.assertEqual(list(self.directory.iterdir()), [self.record])
        manifest = {key: value for key, value in self.launch.call_args.args[2].items() if "MANIFEST" in key}
        record = self.record.stat()
        self.assertEqual(self.start(), [])
        # The Node preload receives the same complete manifest.
        self.assertEqual({key: value for key, value in self.launch.call_args.args[2].items() if "MANIFEST" in key}, manifest)
        self.assertEqual(self.record.stat().st_ino, record.st_ino)
        self.assert_started()

    def test_backup_request_reads_but_never_writes_the_record(self):
        self.write(self.release / "deploy/scripts/backup-control.mjs", "console.log('started');")
        self.write(self.release / "deploy/scripts/backup.mjs")
        # The installed host module is outside the release and never recorded.
        module = "libexec/latex-renderer-updater-slot-entry.mjs"
        complete = sorted([*self.all_files(), module])
        request = ("backup", "request")
        # Nothing is recorded yet after a reboot.
        for _ in range(2):
            self.assertEqual(self.start(request), complete)
            self.assertFalse(self.record.exists())
        self.start()
        record = self.record.read_bytes()
        self.assertEqual(self.start(request), [module])
        self.assert_started()
        self.dependency.write_text(self.dependency.read_text() + "\n")
        self.assertEqual(self.start(request), sorted([module, str(self.dependency.relative_to(self.root))]))
        self.assertEqual(self.record.read_bytes(), record)
        for action in ("verify-latest", "--retention-only"):
            with self.subTest(action=action):
                self.assertEqual(self.start(("backup", action)), complete)
        with patch.object(runtime, "launch_account_command") as account:
            self.assertEqual(self.start(("backup", "--create-only")),
                             [name for name in complete if name.startswith("legacy-tools/")])
            account.assert_called_once()

    def test_changes_are_detected_on_the_next_start(self):
        path = self.dependency
        name = str(path.relative_to(self.root))
        added = self.release / "node_modules/.pnpm/added.js"

        def content():
            path.write_text(path.read_text().replace("verified", "modified"))

        def restored_time():
            info = path.stat()
            path.write_text(path.read_text().replace("modified", "restored"))
            os.utime(path, ns=(info.st_atime_ns, info.st_mtime_ns))
            self.assertEqual((path.stat().st_size, path.stat().st_mtime_ns), (info.st_size, info.st_mtime_ns))

        def replaced():
            copy = path.with_name("copy")
            shutil.copy2(path, copy)
            copy.replace(path)

        self.start()
        for change in (content, restored_time, replaced, lambda: path.chmod(0o600)):
            change()
            self.assertEqual(self.start(), [name])
            self.assertEqual(json.loads(self.record.read_text())["files"][str(path)][1],
                             hashlib.sha256(path.read_bytes()).hexdigest())
            self.assertEqual(self.start(), [])
        self.write(added, "export {};")
        self.assertEqual(self.start(), [str(added.relative_to(self.root))])
        added.unlink()
        self.assertEqual(self.start(), [])
        self.assertNotIn(str(added), self.record.read_text())
        # Ownership and mode checks do not depend on the record.
        path.chmod(0o664)
        with self.assertRaisesRegex(ValueError, "sealed root-owned"):
            self.start()
        path.chmod(0o600)
        self.host.owners[str(path)] = 1000
        with self.assertRaisesRegex(ValueError, "sealed root-owned"):
            self.start()

    def test_every_recorded_property_must_match(self):
        self.start()
        contents = json.loads(self.record.read_text())
        version, _ = contents["files"][str(self.dependency)]
        self.assertEqual(len(version), 9)
        for index in range(len(version)):
            with self.subTest(index=index):
                changed = json.loads(json.dumps(contents))
                changed["files"][str(self.dependency)][0][index] += 1
                self.record.write_text(json.dumps(changed))
                self.assertEqual(self.start(), [str(self.dependency.relative_to(self.root))])

    def test_changed_tools_are_rejected(self):
        self.start()
        (self.tools / "gh").write_text("no")
        with self.assertRaisesRegex(ValueError, "Verify the selected tools"):
            self.start()

    def test_recent_and_changing_files_are_not_recorded(self):
        # Every fixture file is newer than this clock minus the settling time.
        self.clock(-3600)
        self.assertEqual(self.start(), self.all_files())
        # Reuse within one start does not make a recent file reusable later.
        self.assertFalse(self.record.exists())
        self.assertEqual(self.start(), self.all_files())

        changed = self.dependency.stat().st_ctime_ns
        for seconds, recorded in ((9, False), (11, True)):
            with (patch.object(runtime, "time", SimpleNamespace(time_ns=lambda: changed + seconds * 1_000_000_000)),
                  open(self.dependency, "rb") as source):
                checked = runtime.CheckedFiles()
                checked.digest(str(self.dependency), source.fileno(), runtime.os.fstat(source.fileno()))
                self.assertEqual(str(self.dependency) in checked.current, recorded)

        self.clock(3600)
        digest = runtime.sha256

        def touch(fd):
            value = digest(fd)
            if os.readlink(f"/proc/self/fd/{fd}") == str(self.dependency):
                self.dependency.chmod(0o600)
            return value

        with (patch.object(runtime, "sha256", side_effect=touch), open(self.dependency, "rb") as source):
            checked = runtime.CheckedFiles()
            checked.digest(str(self.dependency), source.fileno(), runtime.os.fstat(source.fileno()))
        self.assertEqual((checked.hashed, checked.current), ({}, {}))

    def test_unusable_record_means_a_complete_check(self):
        self.start()
        contents = self.record.read_text()
        record = json.loads(contents)
        complete = self.all_files()

        def use(text):
            return lambda: self.record.write_text(text)

        def symlink():
            self.record.rename(self.root / "elsewhere.json")
            self.record.symlink_to(self.root / "elsewhere.json")

        def directory():
            self.record.unlink()
            self.record.mkdir()

        cases = {
            "missing": self.record.unlink, "empty": use(""), "cut": use(contents[:-9]), "binary": lambda: self.record.write_bytes(b"\xff"),
            "nested": use("[" * 100_000), "list": use("[]"), "format": use(json.dumps(record | {"format": 2})),
            "guard": use(json.dumps(record | {"guard": "0" * 64})), "files": use(json.dumps(record | {"files": []})),
            "entry": use(json.dumps(record | {"files": record["files"] | {"/other": [[], None]}})),
            "digest": use(json.dumps(record | {"files": record["files"] | {"/other": [[], "x"]}})),
            "oversized": use(contents + " " * runtime.CheckedFiles.LIMIT),
            "mode": lambda: self.record.chmod(0o640), "writable": lambda: self.record.chmod(0o660),
            "link": lambda: os.link(self.record, self.root / "second.json"),
            "owner": lambda: self.host.owners.update({str(self.record): 1000}),
            "directory mode": lambda: self.directory.chmod(0o750),
            "directory owner": lambda: self.host.owners.update({str(self.directory): 1000}),
            "symlink": symlink, "directory": directory,
        }
        for name, prepare in cases.items():
            with self.subTest(name=name):
                for path in (self.record, self.root / "second.json"):
                    shutil.rmtree(path) if path.is_dir() else path.unlink(missing_ok=True)
                self.host.owners.clear()
                self.directory.chmod(0o700)
                self.record.write_text(contents)
                self.record.chmod(0o600)
                self.assertEqual(self.start(), [])
                prepare()
                self.assertEqual(self.start(), complete)
                self.launch.assert_called_once()

        # A different guard does not use the digests either.
        shutil.rmtree(self.record)
        self.start()
        self.assertEqual(self.start(), [])
        self.write("libexec/privileged-runtime.py", "other guard")
        self.assertEqual(self.start(), complete)

    def test_missing_or_read_only_directory_does_not_fail_the_unit(self):
        for name in ("open", "rename"):
            with self.subTest(name=name):
                call = getattr(os, name)

                def deny(path, *args, **options):
                    if str(path).startswith("files.") and (name == "rename" or args[0] & os.O_CREAT):
                        raise OSError(errno.EROFS, "Read-only file system")
                    return call(path, *args, **options)

                with patch.object(self.host, name, side_effect=deny, create=True):
                    self.assertEqual(self.start(), self.all_files())
                self.launch.assert_called_once()
                self.assertEqual(list(self.directory.iterdir()), [])
        self.start()
        # A unit that cannot write still uses an existing record.
        self.dependency.chmod(0o600)
        with patch.object(self.host, "rename", side_effect=OSError(errno.EROFS, "Read-only file system"), create=True):
            self.assertEqual(self.start(), [str(self.dependency.relative_to(self.root))])
        shutil.rmtree(self.directory)
        self.assertEqual(self.start(), self.all_files())
        self.assertFalse(self.directory.exists())

    def test_node_still_checks_the_contents_it_loads(self):
        self.start()
        record = json.loads(self.record.read_text())
        record["files"][str(self.dependency)][1] = "0" * 64
        self.record.write_text(json.dumps(record))
        self.assertEqual(self.start(), [])
        _, argv, env = self.launch.call_args.args
        result = self.run_snapshot(argv, env)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Verified module changed before startup", result.stderr)

        script = self.write(self.release / "deploy/scripts/wait-image-manager-http.sh", "exit 0")
        self.start()
        record = json.loads(self.record.read_text())
        record["files"][str(script)][1] = "0" * 64
        self.record.write_text(json.dumps(record))
        with (patch.object(runtime, "exec_shell") as shell,
              self.assertRaisesRegex(ValueError, "Selected service script changed")):
            self.start(("legacy-unit", "wait-image-manager-http"))
        shell.assert_not_called()

    def test_boot_recovery_and_scheduled_backup_never_use_the_record(self):
        self.start()
        contents = self.record.read_bytes()
        release = [path for path in self.all_files() if path.startswith("releases/")]
        tools = [path for path in self.all_files() if path.startswith("legacy-tools/")]
        account = SimpleNamespace(pw_uid=1000)
        with (patch.object(runtime, "CheckedFiles") as checked,
              patch.object(runtime.pwd, "getpwnam", return_value=account),
              patch.object(runtime.grp, "getgrnam", return_value=SimpleNamespace(gr_gid=1000)),
              patch.object(runtime, "_run_node") as launch, patch.object(runtime, "launch_backup")):
            for args in (("host-boot", "auth"), ("host-boot", "finish"), ("check-release", "first"),
                         ("legacy-unit", "run-update-refresh")):
                with self.subTest(args=args):
                    self.assertLessEqual(set(release), set(self.start(args)))
            launch.assert_called()
            for action in ("--create-only", "--retention-only", "verify-latest"):
                with self.subTest(action=action):
                    self.assertLessEqual(set(tools), set(self.start(("backup", action))))
            checked.assert_not_called()
        self.assertEqual(self.record.read_bytes(), contents)


class Runtime(RuntimeFixture):
    def test_provision_only_requires_the_installed_policy(self):
        launch = self.capture_launch()
        boot, release, _ = self.boot_fixture()
        self.legacy_release(release, "1.7.4")
        script = release / "deploy/scripts/host-mutation-boot.mjs"
        for mode in (0o644, 0o664):
            script.chmod(mode)
            runtime.main(["host-boot", "provision"])
            _, argv, env = launch.call_args.args
            self.assertEqual(argv[-2:], [str(boot), "provision"])
            self.assertIn("LATEX_RENDERER_MANIFEST_0", env)
            launch.reset_mock()
        with self.assertRaisesRegex(ValueError, "sealed root-owned"):
            runtime.main(["host-boot", "auth"])
        boot.chmod(0o664)
        with self.assertRaisesRegex(ValueError, "sealed root-owned"):
            runtime.main(["host-boot", "provision"])
        launch.assert_not_called()

    def test_recovery_revalidates_the_selected_protocol(self):
        launch = self.capture_launch()
        _, release, _ = self.boot_fixture()
        check = runtime.check_code_tree

        def replace_script(path, **options):
            if path == str(release):
                self.write(release / "deploy/scripts/host-mutation-boot.mjs", "changed")
            return check(path, **options)

        with patch.object(runtime, "check_code_tree", side_effect=replace_script):
            with self.assertRaisesRegex(ValueError, "scripts changed"):
                runtime.main(["host-boot", "auth"])

        self.legacy_release(release, "1.7.4")
        prepare = runtime.prepare_exec

        def replace_metadata(*args):
            self.write(release / ".latex-renderer-release.json", '{"version":"1.7.8"}')
            return prepare(*args)

        with patch.object(runtime, "prepare_exec", side_effect=replace_metadata):
            with self.assertRaisesRegex(ValueError, "Verified module changed"):
                runtime.main(["host-boot", "auth"])
        launch.assert_not_called()

    def test_compatible_release_requires_verified_recovery_modules(self):
        launch = self.capture_launch()
        _, release, _ = self.boot_fixture()
        scripts = release / "deploy/scripts"
        for name in ("host-mutation-boot.mjs", "refresh-host-runtime.mjs", "image-manager-recovery.mjs"):
            module = scripts / name
            original = module.read_text()
            for change in ("missing", "unsealed", "protocol"):
                if change == "missing":
                    module.unlink()
                elif change == "unsealed":
                    module.chmod(0o664)
                elif name == "host-mutation-boot.mjs":
                    module.write_text("export const recoveryProtocol = '2';")
                else:
                    continue
                for command in (["host-boot", "auth"], ["runtime-refresh"], ["check-release", "first"]):
                    with self.subTest(name=name, change=change, command=command), self.assertRaises(ValueError):
                        runtime.main(command)
                self.write(module, original)
        self.legacy_release(release, "1.7.2")
        metadata = release / ".latex-renderer-release.json"
        for invalid in ('{"version":"1.7.8"}', '{}', 'invalid'):
            metadata.write_text(invalid)
            with self.assertRaises(ValueError):
                runtime.main(["host-boot", "auth"])
        launch.assert_not_called()

    def test_encoded_manifest_limit_at_publication_and_launch(self):
        launch = self.capture_launch()
        _, release, _ = self.boot_fixture()
        runtime.main(["check-release", "first"])
        tree = runtime.check_code_tree(str(release), release=True)
        for index in range(40000):
            path = f"{release}/node_modules/fixture-{index}.js"
            tree.digests[path] = hashlib.sha256(path.encode()).hexdigest()
            tree.versions[path] = ((1, index), 42, 0)
        check = runtime.check_code_tree

        def checked(path, **kwargs):
            return tree if path == str(release) else check(path, **kwargs)

        with patch.object(runtime, "check_code_tree", side_effect=checked):
            for command in (["check-release", "first"], ["host-boot", "auth"]):
                with self.assertRaisesRegex(ValueError, "Recovery manifest exceeds the host launch size limit"):
                    runtime.main(command)
        launch.assert_not_called()

    def test_finish_requires_queued_generation_even_if_current_changed(self):
        launch = self.capture_launch()
        boot, release, _ = self.boot_fixture()
        (self.root / "current").unlink()
        self.compatible_release(self.root / "releases/other")
        (self.root / "current").symlink_to("releases/other")
        runtime.main(["host-boot", "finish"])
        self.assertEqual(launch.call_args.args[1][-3:], [str(boot), "finish", str(release)])
        launch.reset_mock()
        for bad in (None, "", str(self.root / "current"), str(release) + "/../other"):
            with patch.dict(os.environ):
                if bad is None:
                    del os.environ["LATEX_RENDERER_RECOVERY_RELEASE"]
                else:
                    os.environ["LATEX_RENDERER_RECOVERY_RELEASE"] = bad
                with self.assertRaisesRegex(ValueError, "queued release"):
                    runtime.main(["host-boot", "finish"])
        launch.assert_not_called()

    def test_recovery_dependency_replaced_after_its_second_directory_walk(self):
        launch = self.capture_launch()
        _, _, dep = self.boot_fixture()
        replacement = self.write("replacement", dep.read_text())
        walk = runtime.sealed_tree
        passes = 0

        def swap_after_directory(fd, path, **options):
            nonlocal passes
            yield from walk(fd, path, **options)
            if path == str(dep.parent):
                passes += 1
                if passes == 2:
                    replacement.replace(dep)

        with patch.object(runtime, "sealed_tree", side_effect=swap_after_directory):
            with self.assertRaisesRegex(ValueError, "Verified module changed"):
                runtime.main(["host-boot", "auth"])
        self.assertEqual(passes, 2)
        self.assertFalse(replacement.exists())
        launch.assert_not_called()

    def test_boot_and_release_imports_use_the_verified_snapshot(self):
        launch = self.capture_launch()
        boot, release, dep = self.boot_fixture()
        policy = self.write(boot.parent / "mutation-lock.mjs", "export const policy = 'boot';")
        self.write(release / "deploy/scripts/recover.mjs", "export {default} from 'dependency';")
        boot.write_text(f"""
import {{ writeFileSync }} from 'node:fs';
writeFileSync({json.dumps(str(policy))}, 'throw new Error("replacement")');
writeFileSync({json.dumps(str(dep))}, 'throw new Error("replacement")');
const {{policy}} = await import('./mutation-lock.mjs');
const recovery = await import(process.argv[3] + '/deploy/scripts/recover.mjs');
console.log(policy, recovery.default);
""")

        def check_snapshot(_, argv, env):
            result = self.run_snapshot(argv, env)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(result.stdout.strip(), "boot verified")
            result = self.run_snapshot(argv, env)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("changed before startup", result.stderr)

        launch.side_effect = check_snapshot
        runtime.main(["host-boot", "finish"])
        launch.assert_called_once()

    def test_boot_child_rechecks_the_original_dependency_manifest(self):
        launch = self.capture_launch()
        boot, release, dep = self.boot_fixture()
        self.write(boot.parent / "dispatch.mjs", (SCRIPTS / boot.name).read_text())
        self.write(boot.parent / "mutation-lock.mjs", (SCRIPTS / "mutation-lock.mjs").read_text())
        for name in (boot.name, "mutation-lock.mjs"):
            self.write(release / "deploy/scripts" / name, (SCRIPTS / name).read_text())
        self.write("etc/authentication-transaction/journal.json")
        replacement = self.write("replacement", dep.read_text())
        self.write(release / "deploy/scripts/configure-authentication.mjs", """
import value from 'dependency';
console.log(process.argv[2], value);
""")
        boot.write_text(f"""
import {{ recoverSelectedApplication }} from './dispatch.mjs';
import {{ renameSync }} from 'node:fs';
const options = {{ finish: true, configuration: {json.dumps(str(self.root / "etc"))} }};
await recoverSelectedApplication(process.argv[3], true, options);
renameSync({json.dumps(str(replacement))}, {json.dumps(str(dep))});
await recoverSelectedApplication(process.argv[3], true, options);
""")

        def check_snapshot(_, argv, env):
            result = self.run_snapshot(argv, env)
            self.assertEqual(result.stdout.strip(), "--recover-activation verified", result.stderr)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("identity changed before startup", result.stderr)

        launch.side_effect = check_snapshot
        runtime.main(["host-boot", "finish"])
        launch.assert_called_once()

    def test_predecessor_recovery_is_refused_before_auth_or_setup(self):
        self.updater()
        launch = self.capture_launch()
        boot, release, _ = self.boot_fixture()
        self.write(boot.parent / "dispatch.mjs", (SCRIPTS / boot.name).read_text())
        self.write(boot.parent / "mutation-lock.mjs", (SCRIPTS / "mutation-lock.mjs").read_text())
        self.extract_predecessor(release, "1.7.4")
        self.assertFalse((release / "deploy/scripts" / boot.name).stat().st_mode & 0o022)
        self.write("etc/installation-transaction/journal.json")
        (self.root / "current").unlink()
        (self.root / "current").symlink_to("releases/other")
        boot.write_text(f"""
import assert from 'node:assert/strict';
import {{ recoverSelectedApplication, recoverHostApplication }} from './dispatch.mjs';
const configuration = {json.dumps(str(self.root / "etc"))};
const root = process.argv[3];
for (const ready of [false, true])
  await assert.rejects(recoverSelectedApplication(root, ready), /does not support verified recovery/);
for (const finish of [false, true])
  await assert.rejects(recoverHostApplication(root, finish, configuration), /cannot pin the selected/);
""")

        def check_snapshot(_, argv, env):
            result = self.run_snapshot(argv, env)
            self.assertEqual(result.returncode, 0, result.stderr)

        launch.side_effect = check_snapshot
        # Exercise the guarded entry independently of the service mode selection.
        runtime._run_node(str(self.selected), boot.name, ("finish", str(release)), cwd=str(boot.parent),
                          trees=(runtime.check_code_tree(str(boot.parent)),
                                 runtime.check_code_tree(str(release), release=True)), recovery=True)
        launch.assert_called_once()

    def test_compact_transport_rechecks_entry_and_uses_frozen_slots(self):
        launch = self.capture_launch()
        boot, release, _ = self.boot_fixture()
        _, bootstrap, _ = self.updater()
        scripts = release / "deploy/scripts"
        for name in ("http-services", "http-idle-server", "activation-socket", "is-main-module",
                     "mutation-lock", "environment", "runtime-mode", "on-demand-engine", "updater-socket-v1"):
            self.write(scripts / (name + ".mjs"), (SCRIPTS / (name + ".mjs")).read_text())
        entry = self.write(scripts / "updater-transport.mjs", f"""
import {{UpdaterSlots}} from '{bootstrap}/updater-slots.mjs';
if (!UpdaterSlots || process.argv[2] !== 'check') process.exit(2);
""")
        replacement = self.write("replacement", entry.read_text())
        boot.write_text(f"""
import assert from 'node:assert/strict';
import {{renameSync}} from 'node:fs';
import {{prepareHttpActivation}} from '{scripts}/http-services.mjs';
const check = () => prepareHttpActivation(process.argv[3], {{
  values: {{RENDERER_RUNTIME_MODE:'compact', HTTP_IDLE_ENABLED:'true', WORKER_IDLE_ENABLED:'true'}},
  run() {{ throw new Error('transport passed'); }},
}});
assert.throws(check, /transport passed/);
renameSync('{replacement}', '{entry}');
assert.throws(check, /identity changed before startup: .*updater-transport.mjs/);
""")

        def check_snapshot(_, argv, env):
            result = self.run_snapshot(argv, env)
            self.assertEqual(result.returncode, 0, result.stderr)

        launch.side_effect = check_snapshot
        runtime.main(["host-boot", "auth"])

    def test_runtime_wrapper_and_image_manager_use_original_manifest(self):
        launch = self.capture_launch()
        boot, release, _ = self.boot_fixture()
        scripts = release / "deploy/scripts"
        wrapper = self.write(scripts / "setup-runtime-recovery.mjs",
                             (SCRIPTS / "setup-runtime-recovery.mjs").read_text().replace(
                                 "process.geteuid?.()", "0"))
        self.write(scripts / "is-main-module.mjs", (SCRIPTS / "is-main-module.mjs").read_text())
        self.write(scripts / "on-demand-engine.mjs", """
export const withScopedContainerEngine = fn => fn();
export const workerEngineCommand = () => {};
""")
        selected = self.selected
        active = self.write("host-runtime/node-26.0.1-corepack-0.34.6/bin/node", "#!/bin/sh\nexit 93", 0o755)
        (self.root / "host-runtime/active").symlink_to(active.parent.parent.name)
        self.write("local/placeholder")
        (self.root / "local/node").symlink_to("../host-runtime/active/bin/node")
        # Keep the readiness loop and production PATH. Only replace the host
        # account data, Docker socket location and privileged runuser binary.
        sock = self.enterContext(socket.socket(socket.AF_UNIX))
        sock.bind(os.path.relpath(self.root / "docker.sock"))
        wait = (SCRIPTS / "wait-rootless-docker.sh").read_text()
        self.assertIn("&& /usr/sbin/runuser -u", wait)
        runuser = self.write("runuser", f"""#!/bin/sh
set -eu
[ "$PATH" = '{runtime.SYSTEM_PATH}' ]
[ "$PWD" = / ]
[ "$1 $2 $3 $4 $5 $6" = "-u latex-render-worker -- /usr/bin/env -i PATH={runtime.SYSTEM_PATH}" ]
shift 2
[ "$8 $9" = "docker info" ]
echo ready >> '{self.root}/ready'
""", 0o755)
        self.write(scripts / "wait-rootless-docker.sh", """
id() { echo 1000; }
getent() { echo user; }
ROOTLESS_DOCKER_WAIT_ATTEMPTS=1
""" + wait.replace("/run/user/$worker_uid", str(self.root)).replace("/usr/sbin/runuser", str(runuser)))
        for name in ("environment", "image-manager-recovery", "runtime-image-identity", "release-version"):
            self.write(scripts / (name + ".mjs"), (SCRIPTS / (name + ".mjs")).read_text())
        marker = self.root / "executed"
        before = self.write("before.mjs", f"import fs from 'node:fs'; fs.writeFileSync('{marker}', 'bad');")
        self.write("renderer.env", f"""NODE_OPTIONS=--import={before}
NODE_PATH=/unsafe
TEXLIVE_CI_MIRROR_HOST=unsafe
IMAGE_MANAGER_FETCH_TIMEOUT_MS=5678
IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES=false
RENDERER_RUNTIME_MODE=classic
RENDERER_IMAGE=sha256:{'0' * 64}
""")
        restore = (SCRIPTS / "restore-managed-runtime.sh").read_text()
        self.write(scripts / "restore-managed-runtime.sh", f"""
id() {{ echo 0; }}
chown() {{ :; }}
getent() {{ echo user; }}
TMPDIR='{self.root}/restore'
RENDERER_ENV_FILE='{self.root}/renderer.env'
""" + restore.replace("/usr/local/bin/node", str(self.root / "local/node"))
             .replace("/opt/latex-renderer/host-runtime/", str(self.root / "host-runtime") + "/"))
        manager = self.write(scripts / "image-manager.mjs", f"""
import assert from 'node:assert/strict';
import {{existsSync}} from 'node:fs';
import {{loadRestoreSettings}} from './environment.mjs';
assert(globalThis[Symbol.for('latex-renderer.runRecovery')]);
assert.equal(process.execPath, '{selected}');
assert.equal(process.env.LATEX_RENDERER_GENERATION_FDS.split(',').length, 2);
if (process.argv[2] !== '--prepare-initial-runtime') assert.equal(process.argv0, '/proc/self/fd/3');
assert(!process.execArgv.some(arg => arg.startsWith('--env-file')));
if (process.argv[2] !== '--prepare-initial-runtime') {{
  await loadRestoreSettings();
  assert.equal(process.env.IMAGE_MANAGER_FETCH_TIMEOUT_MS, '5678');
  assert.equal(process.env.IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES, 'false');
  if (existsSync('{self.root}/busy')) process.exit(75);
}}
assert.equal(process.env.RENDERER_RUNTIME_MODE, 'compact');
for (const name of ['NODE_OPTIONS', 'NODE_PATH', 'TEXLIVE_CI_MIRROR_HOST'])
  assert.equal(process.env[name], undefined);
console.log(process.argv[2]);
""")
        # Stand in only for systemd's --pipe forwarding. Run both Node children
        # and the real restore shell, including their complete stdin transfer.
        self.install_transient_guard()
        stub = self.write("systemd.mjs", f"""
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
const exec = childProcess.execFileSync;
childProcess.execFileSync = (command, args, options) => {{
  if (command !== '/usr/bin/systemd-run') return exec(command, args, options);
  assert(args.includes('--pipe'));
  assert(args.includes('--property=ReadWritePaths=/opt/latex-renderer/generation-locks'));
  assert(!args.includes('/usr/local/bin/node'));
  assert(!args.includes('{selected}'));
  assert.deepEqual(args.slice(args.indexOf('/usr/bin/python3'), args.indexOf('recovery-runtime')+2),
    ['/usr/bin/python3','-I','-B','-S','{runtime.LIBEXEC}/privileged-runtime.py','recovery-runtime','{release}']);
  const start = args.indexOf('/usr/bin/env');
  assert(start > 0);
  return exec(args[start], args.slice(start + 1), {{
    ...options, env: {{...options.env, NODE_OPTIONS: '--import={before}'}},
  }});
}};
""")
        boot.write_text(f"""
import assert from 'node:assert/strict';
import {{copyFileSync, renameSync}} from 'node:fs';
import {{setupRuntimeRecoveryArgs, runSetupRecoveryCommand, recoverSetupRuntime}} from '{wrapper}';
const image = 'sha256:' + 'a'.repeat(64);
function invoke(action) {{
  const args = setupRuntimeRecoveryArgs('/opt/latex-renderer/releases/first', 1000, 'compact',
     action, action === 'restore' ? undefined : image);
  args[args.indexOf('/usr/local/bin/node') + 1] = '{wrapper}';
  return runSetupRecoveryCommand('/usr/bin/systemd-run', args, {{
    encoding: 'utf8', stdio: ['ignore','pipe','pipe'],
  }});
}}
assert.match(invoke('replace'), /--prepare-initial-runtime/);
assert.match(invoke('confirm'), /--confirm-initial-runtime/);
assert.match(invoke('restore'), /--restore-runtime/);
copyFileSync('{before}', '{self.root}/busy');
// A manager failure must reach the boot helper, even for an unconfigured image.
assert.throws(() => invoke('restore'), {{ status: 1 }});
function replace(path) {{
  copyFileSync(path, path + '.new');
  renameSync(path + '.new', path);
}}
replace('{manager}');
for (const action of ['replace', 'confirm', 'restore'])
  await assert.rejects(recoverSetupRuntime('compact', action, action === 'restore' ? undefined : image),
    /identity changed before startup: .*image-manager.mjs/);
replace('{wrapper}');
assert.throws(() => invoke('restore'), /identity changed before startup: .*setup-runtime-recovery.mjs/);
""")

        def check_snapshot(_, argv, env):
            self.assertEqual(argv[0], str(selected))
            result = self.run_snapshot(argv, env, before=stub)
            self.assertFalse(marker.exists())
            self.assertGreaterEqual(len((self.root / "ready").read_text().splitlines()), 4, result.stderr)
            self.assertEqual(result.returncode, 0, result.stderr)

        launch.side_effect = check_snapshot
        runtime.main(["host-boot", "auth"])

    def test_lan_child_separates_manifest_and_invitation(self):
        launch = self.capture_launch()
        boot, release, _ = self.boot_fixture()
        scripts = release / "deploy/scripts"
        for name in ("is-main-module.mjs", "server-setup-child.mjs", "setup-recovery-activation.mjs"):
            self.write(scripts / name, (SCRIPTS / name).read_text().replace(
                r"\/opt\/latex-renderer", re.escape(str(self.root)).replace("/", r"\/")))
        for directory in ("deploy/lan-https", "packages/server-setup-core/src"):
            for module in (SCRIPTS.parents[1] / directory).glob("*.mjs"):
                self.write(release / directory / module.name, module.read_text())
        state = self.root / "lan"
        state.mkdir(mode=0o700)
        config = self.write("lan.json", json.dumps({
            "format": 1, "role": "client", "stateDirectory": str(state),
            "issuerId": "test", "termsAccepted": True, "allowedNetworks": ["192.168.1.0/24"],
            "provider": {"format": 1, "provider": "akebi-keyless", "keylessFallback": True,
                         "address": "192.168.1.50", "lanDomain": "lan.example.test",
                         "serverOrigin": "https://akebi.example.test"},
        }))
        cli = release / "deploy/lan-https/cli.mjs"
        arch = {"x86_64": "amd64", "aarch64": "arm64"}[os.uname().machine]

        def install_binary():
            binary = self.write(cli.parent / "bin" / ("lan-https-linux-" + arch), mode=0o755)
            shutil.copyfile("/usr/bin/true", binary)
            self.write(cli.parent / "binaries.json", json.dumps({
                "format": 1, "version": "1.0.0", "commit": "a" * 40, "binaries": {arch: {
                    "path": "bin/" + binary.name, "bytes": binary.stat().st_size,
                    "sha256": hashlib.sha256(binary.read_bytes()).hexdigest(),
                }},
            }))
            return binary

        binary = install_binary()
        # Stand in for PAM and systemd before the preload captures the originals.
        stub = self.write("user.mjs", f"""
import assert from 'node:assert/strict';
import cp from 'node:child_process';
const spawn = cp.ChildProcess.prototype.spawn;
cp.ChildProcess.prototype.spawn = function(options) {{
  assert.equal(options.file, '/usr/sbin/runuser');
  assert.equal(options.cwd, '/');
  assert.deepEqual(options.args.slice(1, 6), ['-u', 'latex-renderer', '--', '/usr/bin/env', '-i']);
  assert(options.args.includes('/proc/self/fd/4'));
  assert(!JSON.stringify([options.args, options.envPairs]).includes('a'.repeat(43)));
  options.file = '/usr/bin/env';
  options.args = options.args.slice(4);
  options.envPairs.push('NODE_OPTIONS=--import=/missing.mjs');
  return spawn.call(this, options);
}};
cp.execFileSync = (file, args) => {{
  assert.equal(file, '/usr/bin/systemd-run');
  assert.equal(args.at(-1), '/usr/bin/false');
  assert(args.includes('--setenv=LATEX_RENDERER_RECOVERY_RELEASE={release}'));
  globalThis.queued = (globalThis.queued ?? 0) + 1;
}};
""")
        boot.write_text(f"""
import assert from 'node:assert/strict';
import {{copyFileSync, renameSync, readFileSync}} from 'node:fs';
import {{runServerSetupChild}} from '{scripts}/server-setup-child.mjs';
import {{queueSetupRecoveryActivation}} from '{scripts}/setup-recovery-activation.mjs';
for (const kind of ['ingress', 'authentication'])
  queueSetupRecoveryActivation(kind, undefined, '{release}');
assert.equal(globalThis.queued, 2);
const invitationCode = 'a'.repeat(43);
const run = (action, input = '') => runServerSetupChild('/usr/sbin/runuser',
  ['-u', 'latex-renderer', '--', '/usr/local/bin/node', '{cli}', 'client', action, '--config', '{config}'],
  input, {{ timeoutMs: 5000, maxOutputBytes: 1024 }});
assert(JSON.parse(await run('init')).initialized);
assert(JSON.parse(await run('set-invitation', JSON.stringify({{invitationCode}}))).saved);
assert.equal(JSON.parse(readFileSync('{state}/invitation.json')).invitationCode, invitationCode);
assert.equal(await run('keyless-check'), '');
renameSync('{binary}', '{binary}.old');
copyFileSync('{binary}.old', '{binary}');
await assert.rejects(run('keyless-check'), /Prepared setup child failed/);
renameSync('{binary}.old', '{binary}');
const dependency = '{cli.parent}/client-state.mjs';
copyFileSync(dependency, dependency + '.new');
renameSync(dependency + '.new', dependency);
await assert.rejects(run('init'), /Prepared setup child failed/);
copyFileSync('{cli}', '{cli}.new');
renameSync('{cli}.new', '{cli}');
await assert.rejects(run('init'), /identity changed before startup/);
""")

        def check_snapshot(_, argv, env):
            result = self.run_snapshot(argv, env, before=stub)
            self.assertEqual(result.returncode, 0, result.stderr[:1200])

        launch.side_effect = check_snapshot
        runtime.main(["host-boot", "finish"])

        # v1.7.4 gives execve a pathname after closing its package FD.
        # Reuse the account-switch fixture with the unmodified tagged CLI.
        self.legacy_release(release, "1.7.4")
        install_binary()
        boot.write_text(f"""
import assert from 'node:assert/strict';
import {{copyFileSync, renameSync}} from 'node:fs';
import {{runServerSetupChild}} from '{scripts}/server-setup-child.mjs';
const run = () => runServerSetupChild('/usr/sbin/runuser',
  ['-u', 'latex-renderer', '--', '/usr/local/bin/node', '{cli}', 'client', 'keyless-check', '--config', '{config}'],
  '', {{ timeoutMs: 5000, maxOutputBytes: 1024 }});
assert.equal(await run(), '');
renameSync('{binary}', '{binary}.old');
copyFileSync('{binary}.old', '{binary}');
await assert.rejects(run(), /Prepared setup child failed/);
""")
        dispatch = re.sub(r"const keylessConfig = .*?;", f"const keylessConfig = '{config}';",
                          runtime.RECOVERY_DISPATCH)
        with patch.object(runtime, "RECOVERY_DISPATCH", dispatch):
            runtime.main(["host-boot", "finish"])

    def test_image_shell_sources_and_docker_inputs_are_bound_to_recovery(self):
        launch = self.capture_launch()
        boot, release, _ = self.boot_fixture()
        scripts = release / "deploy/scripts"
        for name in ("is-main-module", "image-manager-recovery", "runtime-image-identity", "release-version"):
            self.write(scripts / (name + ".mjs"), (SCRIPTS / (name + ".mjs")).read_text())
        names = ["build-language-runtime.sh", "generate-texlive-profile.sh", "resolve-texlive-snapshot.sh",
                 "smoke-test-renderer-basic.sh", "smoke-test-renderer-engines.sh"]
        for name in [*names, "smoke-container.sh"]:
            self.write(scripts / name, (SCRIPTS / name).read_text())
        for source in (SCRIPTS.parents[1] / "renderer").iterdir():
            if source.is_file():
                self.write(release / "renderer" / source.name, source.read_text())
        boot.write_text(f"""
import assert from 'node:assert/strict';
import {{execFileSync}} from 'node:child_process';
import {{copyFileSync, renameSync, writeFileSync}} from 'node:fs';
import {{deploymentScript, shellArgs, stageRenderer}} from '{scripts}/image-manager-recovery.mjs';
const names = {json.dumps(names)};
for (const name of names) {{
  const path = deploymentScript(name);
  const args = shellArgs([path, 'one argument']);
  assert.deepEqual(args.slice(2), [path, 'one argument']);
  assert.throws(() => execFileSync('/bin/sh', ['-n', ...args]), /Denied/);
  assert(!args[1].includes('exec node'));
  console.log(JSON.stringify(args[1]));
  if (name.startsWith('smoke-')) {{
    assert(!args[1].includes('. "$repo_root/deploy/scripts/smoke-container.sh"'));
    assert(args[1].includes('run_smoke_container()'));
    assert(args[1].startsWith('node() {{ /proc/self/fd/3 "$@"; }}'));
  }}
}}
await stageRenderer('{release}', '{self.root}/base', true);
await stageRenderer('{release}', '{self.root}/runtime', false);
writeFileSync('{release}/renderer/compile.sh', 'exit 90');
await assert.rejects(stageRenderer('{release}', '{self.root}/changed', false), /module changed/);
process.env.TEXLIVE_CI_MIRROR_HOST = 'unexpected';
assert.throws(() => shellArgs([deploymentScript(names[2])]), /CI snapshot/);
delete process.env.TEXLIVE_CI_MIRROR_HOST;
const helper = deploymentScript('smoke-container.sh');
renameSync(helper, helper + '.old');
copyFileSync(helper + '.old', helper);
for (const name of names.slice(3))
  assert.throws(() => shellArgs([deploymentScript(name)]), /identity changed.*smoke-container/);
for (const name of names) {{
  const path = deploymentScript(name);
  writeFileSync(path, 'exit 91');
  assert.throws(() => shellArgs([path]), /module changed/);
}}
assert.throws(() => shellArgs(['{self.root}/not-registered.sh']), /Unverified recovery entry/);
""")

        def check_snapshot(_, argv, env):
            result = self.run_snapshot(argv, env)
            self.assertEqual(result.returncode, 0, result.stderr)

            sources = [json.loads(line) for line in result.stdout.splitlines()]
            self.assertEqual(len(sources), len(names))
            for source in sources:
                subprocess.run(["/bin/sh", "-n", "-c", source], check=True)
                if source.startswith("node()"):
                    with self.selected.open() as fd:
                        body = f"exec 3</proc/self/fd/{fd.fileno()}\n" + source.splitlines()[0]
                        path = subprocess.check_output(["/bin/sh", "-c", body + "\nnode -p process.execPath"],
                                                       pass_fds=(fd.fileno(),), text=True, env={"PATH": "/missing"})
                    self.assertEqual(path.strip(), str(self.selected))

        launch.side_effect = check_snapshot
        runtime.main(["host-boot", "auth"])

    def test_recovery_quota_source_and_checked_advisory_executable(self):
        launch = self.capture_launch()
        boot, release, _ = self.boot_fixture()
        scripts = release / "deploy/scripts"
        for name in ("scoped-renderer-storage.mjs", "command-output.mjs"):
            self.write(scripts / name, (SCRIPTS / name).read_text())
        quota = self.write(scripts / "renderer-project-quota.py", f"""
import json, os, sys
assert sys.flags.isolated and sys.flags.no_site and sys.flags.dont_write_bytecode
info = os.stat('{self.root}')
print(json.dumps(dict(device=str(info.st_dev), inode=str(info.st_ino), project='12',
                      enforced=True, hardBytes=456, hardInodes=12)))
""")
        self.write(scripts / "release-version.mjs", (SCRIPTS / "release-version.mjs").read_text())
        self.write("gh", """#!/bin/sh
case "$*" in
  --version) echo 'gh version 2.98.0' ;;
  'attestation verify --help') exit 0 ;;
  'attestation verify fixture') printf verified ;;
  *) exit 1 ;;
esac
""", 0o755)
        cli = (SCRIPTS / "github-cli.mjs").read_text()
        self.write(scripts / "github-cli.mjs", cli.replace("openCandidate = openGitHubCli",
                                                          "openCandidate = fixture") + f"""
export let closed = false;
async function fixture(path) {{
  if (path !== '/usr/bin/gh' || closed) throw new Error('Expected system verifier');
  const handle = await open('{self.root}/gh', 'r');
  return {{path, fd: handle.fd, close() {{ closed = true; return handle.close(); }} }};
}}
""")
        boot.write_text(f"""
import assert from 'node:assert/strict';
import {{writeFileSync}} from 'node:fs';
import {{readProjectHardLimits}} from '{scripts}/scoped-renderer-storage.mjs';
import {{runGitHubCli}} from '{scripts}/command-output.mjs';
import {{closed}} from '{scripts}/github-cli.mjs';
const limits = () => readProjectHardLimits('{self.root}', 12);
assert.deepEqual(limits(), {{bytes:456n, files:12n}});
writeFileSync('{quota}', 'raise RuntimeError()');
assert.throws(limits, error => error.cause.message.includes('changed before startup'));
const options = {{env: {{HOME:'{self.root}', PATH:'/usr/bin:/bin'}}}};
assert.equal(await runGitHubCli(['attestation', 'verify', 'fixture'], options), 'verified');
assert(closed);
await assert.rejects(runGitHubCli([], options), /verified package/);
""")

        def check_snapshot(_, argv, env):
            result = self.run_snapshot(argv, env)
            self.assertEqual(result.returncode, 0, result.stderr)

        launch.side_effect = check_snapshot
        runtime.main(["host-boot", "auth"])

    def test_provision_and_refresh_enforce_policy_without_a_release_manifest(self):
        launch = self.capture_launch()
        boot, release, _ = self.boot_fixture()
        common = """
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
const guarded = globalThis[Symbol.for('latex-renderer.runRecovery')];
assert(guarded);
assert.throws(() => spawnSync('/usr/local/bin/node', ['--version']), /Denied/);
assert.equal(spawnSync('/usr/bin/id', ['-u']).status, 0);
"""
        boot.write_text(common + "assert.equal(guarded.probeVersion, undefined);")
        candidate = self.root / "host-runtime/.runtime-stage-abcdef"
        (candidate / "bin").mkdir(parents=True)
        node = candidate / "bin/node"
        os.link(self.selected, node)
        corepack = self.write(candidate / "corepack/dist/corepack.js", """
const assert = require('node:assert/strict');
assert.throws(() => require('node:child_process').spawnSync('/usr/bin/id'), /Denied/);
assert.equal(process.argv[2], '--version');
console.log(require('./version.cjs'));
""")
        self.write(corepack.parent / "version.cjs", "module.exports = '0.34.6';")
        self.write(release / "deploy/scripts/refresh-host-runtime.mjs", common + f"""
const node = '{node}';
const corepack = '{corepack}';
assert.throws(() => guarded.probeVersion('/usr/local/bin/node', ['--version']), /Denied/);
assert.throws(() => guarded.probeVersion(node, [corepack, 'install']), /Denied/);
for (const [args, expected] of [[['--version'], process.version], [[corepack, '--version'], '0.34.6']]) {{
  const result = guarded.probeVersion(node, args);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), expected);
}}
""")
        # Model the sealed candidate's ownership in JS as in HostFixture.
        owner = self.write("candidate-owner.mjs", f"""
import fs from 'node:fs';
import {{syncBuiltinESMExports}} from 'node:module';
const fstat = fs.fstatSync;
fs.fstatSync = (fd, options) => {{
  const info = fstat(fd, options);
  if (fs.readlinkSync('/proc/self/fd/' + fd) === '{node}') info.uid = 0;
  return info;
}};
syncBuiltinESMExports();
""")

        def check_snapshot(_, argv, env):
            result = self.run_snapshot(argv, env, before=owner)
            self.assertEqual(result.returncode, 0, result.stderr)

        launch.side_effect = check_snapshot
        runtime.main(["host-boot", "provision"])
        runtime.main(["runtime-refresh"])
        self.assertEqual(launch.call_count, 2)

    def test_guarded_restore_selects_initial_runtime(self):
        launch = self.capture_launch()
        boot, release, _ = self.boot_fixture(None)
        scripts = release / "deploy/scripts"
        restore = (SCRIPTS / "restore-managed-runtime.sh").read_text()
        self.write(scripts / "restore-managed-runtime.sh", """
id() { echo 0; }
getent() { echo user; }
chown() { :; }
""" + restore.replace("/opt/latex-renderer/host-runtime/", str(self.root / "host-runtime") + "/"))
        self.write(scripts / "image-manager.mjs", f"""
import assert from 'node:assert/strict';
assert(globalThis[Symbol.for('latex-renderer.runRecovery')]);
assert.equal(process.execPath, '{self.selected}');
assert.deepEqual(process.argv.slice(2), ['--restore-runtime', '--cold']);
console.log('initial');
""")
        boot.write_text(f"""
const run = globalThis[Symbol.for('latex-renderer.runRecovery')];
const output = run(['{scripts}/restore-managed-runtime.sh', '--cold'], {{
  env: {{IMAGE_MANAGER_REPO_ROOT: '{release}', TMPDIR: '{self.root}/restore'}},
}}, '/bin/sh');
console.log(output.toString().trim());
""")

        def check_snapshot(_, argv, env):
            self.assertEqual(argv[0], str(self.selected))
            result = self.run_snapshot(argv, env)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("Restored managed TeX runtime: initial", result.stdout)

        launch.side_effect = check_snapshot
        runtime.main(["host-boot", "auth"])
        (self.root / "host-runtime/confirmed").symlink_to(".")
        runtime.main(["host-boot", "auth"])
        local = self.root / "local/node"
        local.unlink()
        self.selected.rename(local)
        self.register_node(local)
        (self.root / "host-runtime").rename(self.root / "removed")
        manager = scripts / "image-manager.mjs"
        manager.write_text(manager.read_text().replace(str(self.selected), str(local)) + """
import { statSync } from 'node:fs';
assert.equal(process.argv0, '/proc/self/fd/3');
// Node can reuse the closed descriptor during startup.
const fd = statSync('/proc/self/fd/3', {throwIfNoEntry: false});
const exe = statSync('/proc/self/exe');
assert.ok(!fd || fd.dev !== exe.dev || fd.ino !== exe.ino);
""")
        self.selected = local
        runtime.main(["host-boot", "auth"])
        self.assertEqual(launch.call_count, 3)

    def test_deployment_restore_settings_and_real_rollback_scripts(self):
        renderer = self.write("renderer.env", """NODE_OPTIONS=--bad-option
NODE_PATH=/bad
TEXLIVE_IMAGE_REPOSITORY=verified
TEXLIVE_ARCHIVE_ROOT=/archive
IMAGE_MANAGER_FETCH_TIMEOUT_MS=12345
RUNTIME_FORMAT_JOBS=7
""")
        scripts = self.root / "deploy/scripts"
        self.write(scripts / "environment.mjs", (SCRIPTS / "environment.mjs").read_text())
        manager = (SCRIPTS / "image-manager.mjs").read_text()
        # Run the actual startup condition and loader with a lightweight manager.
        start = manager.index("const guardedRecovery =")
        end = manager.index("const host =", start)
        check = """
import assert from 'node:assert/strict';
assert.equal(process.env.NODE_OPTIONS, undefined);
assert.equal(process.env.NODE_PATH, undefined);
assert.equal(process.env.TEXLIVE_IMAGE_REPOSITORY, 'verified');
assert.equal(process.env.TEXLIVE_ARCHIVE_ROOT, '/archive');
assert.equal(process.env.IMAGE_MANAGER_FETCH_TIMEOUT_MS, '12345');
assert.equal(process.env.RUNTIME_FORMAT_JOBS, '2');
assert.equal(process.env.LATEX_RENDERER_RESTORE_LOCK_HELD, '1');
assert.deepEqual(process.argv.slice(2), ['--restore-runtime', '--cold', '--defer-rebuild', '--reconcile-legacy']);
console.log('checked');
"""
        deploy = (SCRIPTS / "deploy-production-release.sh").read_text()
        body = deploy[deploy.index("  restore_script="):deploy.index("\nelse\n  echo \"Preserving the configured")]
        # Only stub the host-specific account/directory operations, after
        # dispatch has examined the unmodified tagged script.
        wrapper = """
sh() {
  prefix='id() { echo 0; }
getent() { echo user; }
chown() { :; }'
  if [ "$1" = -eu ]; then
    body=$3
    shift 3
  else
    body=$(cat "$1")
  fi
  /bin/sh -eu -c "$prefix
$body" "$@"
}
set -- --cold --defer-rebuild --reconcile-legacy
"""
        for tag in (None, "1.7.4", "1.7.5", "1.7.6", "1.7.7", "1.7.8"):
            with self.subTest(tag=tag), open(os.environ["FIXTURE_NODE"], "rb") as node:
                name = "restore-managed-runtime.sh"
                self.write(scripts / name, predecessor(name, tag) if tag else (SCRIPTS / name).read_text())
                startup = "" if tag else "import { loadRestoreSettings } from './environment.mjs';\n" + manager[start:end]
                self.write(scripts / "image-manager.mjs", startup + check)
                result = subprocess.run(["/bin/sh", "-eu", "-c", f"exec 3</proc/self/fd/{node.fileno()}\n" + wrapper + body],
                    pass_fds=(node.fileno(),), capture_output=True, text=True,
                    env={"IMAGE_MANAGER_REPO_ROOT": str(self.root), "RENDERER_ENV_FILE": str(renderer),
                         **({} if tag else {"NODE_OPTIONS": "--invalid", "NODE_PATH": "/untrusted"}),
                         "LATEX_RENDERER_DEPLOY_NODE": "/proc/self/fd/3",
                         "source_root": str(self.root), "tools_root": str(self.root), "RUNTIME_FORMAT_JOBS": "2",
                         "TMPDIR": str(self.root / "restore")})
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn("Restored managed TeX runtime: checked", result.stdout)

    def test_unguarded_restore_passes_renderer_env_to_snapshot_resolver(self):
        renderer = self.write("renderer.env", "HTTPS_PROXY=http://proxy.test:8080\n")
        proxy = self.root / "observed"
        self.write("curl", f"""#!/bin/sh
printf '%s' "$HTTPS_PROXY" > '{proxy}'
case "$*" in
  *texlive.tlpdb) printf 'name 00texlive.config\\ndepend release/2026\\n' ;;
  *) printf '%0128d' 0 ;;
esac
""", 0o755)
        self.write("deploy/scripts/image-manager.mjs", f"""
import {{execFileSync}} from 'node:child_process';
execFileSync('/bin/sh', ['{SCRIPTS}/resolve-texlive-snapshot.sh', '2026-01-01'], {{
  env: {{...process.env, PATH: '{self.root}:/usr/bin:/bin'}},
}});
""")
        source = (SCRIPTS / "restore-managed-runtime.sh").read_text()
        result = subprocess.run(["/bin/sh", "-c", """
id() { echo 0; }
getent() { echo user; }
chown() { :; }
""" + source.replace("/usr/local/bin/node", os.environ["FIXTURE_NODE"])], capture_output=True, text=True,
                                env={"IMAGE_MANAGER_REPO_ROOT": str(self.root), "RENDERER_ENV_FILE": str(renderer),
                                     "TMPDIR": str(self.root / "restore")})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(proxy.read_text(), "http://proxy.test:8080")

    def test_guarded_restore_rejects_unselected_node_paths(self):
        source = "id() { echo 0; }\n" + (SCRIPTS / "restore-managed-runtime.sh").read_text()
        for path in ("", "/usr/local/bin/node", "/proc/123/exe", "/opt/latex-renderer/host-runtime/active/bin/node",
                     "/opt/latex-renderer/host-runtime/bin/node",
                     "/opt/latex-renderer/host-runtime/node-24.20.0-corepack-0.34.6/bin/node",
                     "/opt/latex-renderer/host-runtime/node-24/../active/bin/node",
                     "/opt/latex-renderer/host-runtime/node-24.01.0-corepack-0.34.6/bin/node",
                     "/opt/latex-renderer/host-runtime/node-25.0.0-corepack-0.34.6/bin/node",
                     "/opt/latex-renderer/host-runtime/node-other/bin/node"):
            result = subprocess.run(["/bin/sh", "-c", source, "--import=data:text/javascript;base64,abc#recovery",
                                     path, "--check-initial-image"], env={"TMPDIR": str(self.root / "restore")})
            self.assertEqual(result.returncode, 64)
            self.assertFalse((self.root / "restore").exists())

    def test_guarded_exec_inventory(self):
        # Include dynamic entry points as well as transitive local imports.
        pending = [SCRIPTS / (name + ".mjs") for name in (
            "host-mutation-boot", "configure-authentication", "server-setup-recovery", "server-setup-initial-host",
            "setup-runtime-recovery", "image-manager", "prepare-renderer-output", "updater-transport",
            "server-setup-owner", "refresh-host-runtime", "update-manager", "update-manager-helper",
            "install-updater", "updater-slot-entry", "updater-activation", "updater-bootstrap", "upgrade-updater", "release-build-worker",
            "backup-control", "restore-test", "backup", "release-retention", "update-recovery-entry", "n624-latex-server",
            "restore-command",
        )] + [SCRIPTS.parent / "lan-https/cli.mjs"]
        seen = set()
        while pending:
            path = pending.pop().resolve()
            if path in seen:
                continue
            seen.add(path)
            code = path.read_text()
            for name in re.findall(r"""(?:from\s*|import\s*\(\s*)["'](\.[^"']+\.mjs)["']""", code):
                pending.append(path.parent / name)
        fixtures = SCRIPTS.parents[1] / "tests/fixtures"
        analyzer = fixtures / "recovery-exec-inventory.mjs"

        def inventory(paths):
            return json.loads(subprocess.check_output([os.environ["FIXTURE_NODE"], analyzer, *paths],
                                                      cwd=SCRIPTS.parents[1], text=True))

        sample = self.write("bindings.mjs", """
import { exec as shell } from "node:child_process";
import * as cp from "child_process";
const { spawn: start } = cp;
const { execFile: launch } = require("node:child_process");
const sync = cp.spawnSync;
shell("command"); start("file", ["a"]); launch(binary, flags); sync(other, ["b"]);
let x, y, fork, tools;
x = cp.exec; x("assigned");
let run; (run) = cp.exec; run("test");
tools = { run: cp.spawn }; tools.run(file, options);
tools.launch = cp.execFile; tools["launch"](path, args);
({ execSync: y, fork, spawnSync: tools.sync } = cp);
y("destructured"); fork(modulePath, argv); tools.sync(other, flags);
({ launch: x } = tools); x(path, args);
[x] = [cp.spawn]; x("array", flags);
""")
        self.assertEqual(list(inventory([sample]).values()), [[
            ["exec", '"command"'], ["spawn", '"file"', '["a"]'], ["execFile", "binary", "flags"],
            ["spawnSync", "other", '["b"]'],
            ["exec", '"assigned"'], ["exec", '"test"'], ["spawn", "file", "options"], ["execFile", "path", "args"],
            ["execSync", '"destructured"'], ["fork", "modulePath", "argv"], ["spawnSync", "other", "flags"],
            ["execFile", "path", "args"], ["spawn", '"array"', "flags"],
        ]])
        # Dynamic arguments remain expressions. Review their producers when
        # changing a helper. Static analysis cannot prove all runtime values.
        self.assertEqual(inventory(sorted(seen)), json.loads((fixtures / "recovery-exec-inventory.json").read_text()))
        self.assertNotIn("wait-update-manager-socket.sh", (SCRIPTS / "refresh-host-runtime.mjs").read_text())

    def test_checked_shell_inventory(self):
        dispatch = {"wait-rootless-docker.sh", "configure-renderer-storage-acl.sh", "restore-managed-runtime.sh"}
        manager = {"build-language-runtime.sh", "generate-texlive-profile.sh", "resolve-texlive-snapshot.sh",
                   "smoke-test-renderer-basic.sh", "smoke-test-renderer-engines.sh"}
        self.assertEqual(set(re.findall(r'deploymentScript\("([^"]+)"\)', (SCRIPTS / "image-manager.mjs").read_text())),
                         manager)
        for group, expected in (("function runRecovery(", dispatch), ("runRecovery.shellArgs =", manager)):
            body = runtime.RECOVERY_DISPATCH.split(group)[1].split(".some(name =>")[0]
            self.assertEqual(set(re.findall(r"'([\w-]+\.sh)'", body)), expected)
        sourcing = re.compile(r"(?:(?:^|[;|&(){`#])\s*|\b(?:then|do|else|if|elif|while|until|time|exec|command|builtin)\s+|!\s+)(?:\.|source)(?=[\s;|&()<>`]|$)", re.M)

        def sources_file(source):
            return any(sourcing.search(re.sub(r"""['"\\]""", "", text))
                       for text in (source, source.replace("\\\n", "")))

        self.assertTrue(sources_file('# comment \\\n"." /dev/null'))
        self.assertTrue(sources_file("echo x\\\n#; . /dev/null"))
        self.assertTrue(sources_file("so\\\nurce /dev/null"))
        for prefix in ("", "true;", "true&&", "true|", "(", "{ ", "then ", "do\t", "else ", "# ", "# comment; ",
                       "if ", "elif ", "while ", "until ", "! ", "time ", "exec ", "command ", "builtin "):
            for keyword in (".", "source", "'.'", '"."', r"\.", "'source'", '"source"', r"\source", 'so"ur"ce'):
                self.assertTrue(sources_file(prefix + keyword + "\tfile"), prefix + keyword)
        # F6: these two data inputs remain path reads, not executable inputs.
        data = set()
        for name in dispatch | manager | {"smoke-container.sh"}:
            source = (SCRIPTS / name).read_text()
            subprocess.run(["/bin/sh", "-n", "-c", source], check=True)
            if name == "resolve-texlive-snapshot.sh":
                # The dispatcher removes this exact CI branch before sh -c.
                source = source.replace('  resolver_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)\n'
                                        '  exec node "$resolver_dir/resolve-texlive-ci-snapshot.mjs" "$requested"', "")
            if name.startswith("smoke-test-"):
                include = '. "$repo_root/deploy/scripts/smoke-container.sh"'
                self.assertEqual(source.count(include), 1)
                source = source.replace(include, "")
                data.update(re.findall(r'\$repo_root/([^"]+)', source))
            if name == "restore-managed-runtime.sh":
                writer = ('TMPDIR="$tmp_root" exec "$node" ${node_option:+"$node_option"} \\\n'
                          '    "$repo_root/deploy/scripts/image-manager.mjs" "$@"')
                self.assertEqual(source.count(writer), 1)
                source = source.replace(writer, writer.replace("exec ", ""))
            self.assertFalse(sources_file(source), name)
            for line in source.splitlines():
                line = line.strip()
                if line.startswith("#"):
                    continue
                if name == "configure-renderer-storage-acl.sh" and line.startswith('find "$storage_root" '):
                    self.assertIn(" -exec setfacl -m ", line)
                    line = line.replace(" -exec setfacl -m ", " ", 1)
                self.assertNotRegex(line, r'\bexec\s+|(?:^|[\s;|&()])(?:[^ ]*/)?python[0-9.]*\s', name)
                if "$repo_root" in line:
                    self.assertTrue(line.startswith((
                        'IMAGE_MANAGER_REPO_ROOT="$repo_root" ', '"$repo_root/deploy/scripts/image-manager.mjs" "$@"',
                        'renderer_source=${RENDERER_RUNTIME_SOURCE:-$repo_root/renderer}',
                        'cp -R "$repo_root/tests/fixtures/runtime-basic/." "$input/"',
                        '--security-opt "seccomp=$repo_root/deploy/security/seccomp.json"',
                    )), line)
                if "$0" in line:
                    self.assertTrue(line.startswith(("repo_root=$(CDPATH=", 'case "$0" in',
                                                     "'--import=data:text/javascript;base64,'")), line)
                if re.search(r'(?:^|[\s;|&()])(?:[^ ]*/)?node\s', line):
                    self.assertTrue(name.startswith("smoke-test-") and line.startswith("node --input-type=module - ")
                                    and line.endswith("<<'NODE'"), line)
                if '"$node"' in line:
                    self.assertTrue(line in ('case "$node" in', '"$node" --input-type=module - "$renderer_env" <<\'NODE\'')
                                    or '"$node" ${node_option:+"$node_option"}' in line, line)
        self.assertEqual(data, {"deploy/security/seccomp.json", "tests/fixtures/runtime-basic/."})

    def test_restore_setting_inventory(self):
        manager = (SCRIPTS / "image-manager.mjs").read_text()
        settings = set(re.findall(r'process\.env(?:\.|,\s*")([A-Z_0-9]+)', manager))
        policy = (SCRIPTS / "image-cleanup-policy.mjs").read_text()
        environment = (SCRIPTS / "environment.mjs").read_text()
        policy += environment.split("export function runtimeMode(")[1].split("export function httpIdle")[0]
        policy += environment.split("export function managerIdleConfiguration(")[1]
        settings.update(re.findall(r'environment(?:\.|,\s*")([A-Z_0-9]+)', policy))
        for name in ("restore-managed-runtime", "resolve-texlive-snapshot", "generate-texlive-profile",
                     "build-language-runtime", "smoke-test-renderer-basic", "smoke-test-renderer-engines",
                     "smoke-container"):
            settings.update(re.findall(r'\$\{([A-Z][A-Z_0-9]*)', (SCRIPTS / (name + ".sh")).read_text()))
        # Service/restore-owned paths and switches, CI and generated build values
        # cannot be supplied by renderer.env. Proxies and RENDERER_IMAGE are parsed separately.
        fixed = {
            "IMAGE_MANAGER_HOST", "IMAGE_MANAGER_PORT", "IMAGE_MANAGER_TOKEN_FILE", "RENDERER_ENV_FILE",
            "IMAGE_MANAGER_REPO_ROOT", "IMAGE_MANAGER_STATE_ROOT", "IMAGE_MANAGER_STATE_FILE", "TMPDIR",
            "RENDERER_ENVIRONMENT_ROOT", "RENDERER_WORKER_USER", "LATEX_RENDERER_RESTORE_LOCK_HELD",
            "DOCKER_CONFIG", "NOTIFY_SOCKET", "GITHUB_OUTPUT", "TEXLIVE_CI_MIRROR_HOST",
            "RENDERER_RUNTIME_SOURCE", "RUNTIME_EXPECTED_BASE_ID", "RUNTIME_BUILD_METADATA_FILE",
            "RUNTIME_BUILDX_BUILDER", "RUNTIME_NO_CACHE", "BASE_IMAGE", "TEXLIVE_LANGUAGES", "TEXLIVE_REPOSITORY",
            "CI_RENDERER_IO_BENCHMARK", "RENDERER_SMOKE_GEOMETRY", "BACKUP_SOURCE_COORDINATION_DIR",
        }
        loader = environment.split("for (const key of [")[1].split("]")[0]
        self.assertEqual(set(re.findall(r'"([A-Z_0-9]+)"', loader)), settings - fixed)

    def test_empty_verified_manifest_refused(self):
        with self.assertRaisesRegex(ValueError, "Empty verified module manifest"):
            with runtime.snapshot_option([runtime.CheckedTree(None, {}, {})]):
                self.fail("empty snapshot reached exec")

    def test_recovery_policy_sync_async_and_execve(self):
        launch = self.capture_launch()
        boot, release, _ = self.boot_fixture()
        scripts = release / "deploy/scripts"
        for name in ("server-setup-child", "setup-runtime-recovery", "is-main-module", "on-demand-engine",
                     "runtime-mode", "environment"):
            self.write(scripts / (name + ".mjs"), (SCRIPTS / (name + ".mjs")).read_text())
        self.write(scripts / "build-language-runtime.sh", """
[ "$LATEX_RENDERER_GENERATION_FDS" = 4,5 ] || exit 1
for fd in 4 5; do
  case "$(readlink /proc/$$/fd/$fd)" in */generation-locks/*.lock) ;; *) exit 2 ;; esac
done
printf checked
""")
        self.write(scripts / "generate-texlive-profile.sh", "true;'.'\t/missing")
        self.write(scripts / "resolve-texlive-snapshot.sh", "true&&'source'\t/missing")
        self.write(scripts / "wait-rootless-docker.sh", '# comment \\\n"." /dev/null')
        self.write(scripts / "configure-renderer-storage-acl.sh", "echo x\\\n#; . /dev/null")
        self.write(scripts / "smoke-container.sh", "true")
        for suffix, command in (("basic", r"true|\."), ("engines", "true;source")):
            self.write(scripts / f"smoke-test-renderer-{suffix}.sh",
                       '. "$repo_root/deploy/scripts/smoke-container.sh"\n' + command + "\t/missing")
        self.write(scripts / "other.sh", "exit 0")
        (self.root / "node-link").symlink_to("/proc/self/exe")
        self.write(scripts / "document-requirements-inventory.mjs",
                   (SCRIPTS / "document-requirements-inventory.mjs").read_text())
        self.write(scripts / "restore-managed-runtime.sh", """
case "$0" in '--import=data:text/javascript;base64,'*'#recovery') ;; *) exit 1 ;; esac
[ "$1" = /proc/self/fd/3 ] && [ "$1" -ef "$EXPECTED" ] && [ "$2" = --check-initial-image ]
""")
        self.write(scripts / "child.mjs", """
import assert from 'node:assert/strict';
for (const key of ['NODE_OPTIONS', 'NODE_PATH', 'LD_PRELOAD', 'LD_LIBRARY_PATH', 'GCONV_PATH', 'MALLOC_TRACE'])
  assert.equal(process.env[key], undefined);
assert.equal(process.env.NODE_USE_SYSTEM_CA, '1');
""")
        # Exercise the real ingress argument builder without touching systemd.
        host = (SCRIPTS / "server-setup-initial-host.mjs").read_text()
        builder = host[host.index("export function serverSetupIngressCheckArgs"):host.index("export function lanConfiguration")]
        self.write(scripts / "nginx.mjs", builder)
        stub = self.write("system-tools.mjs", """
import cp from 'node:child_process';
import assert from 'node:assert/strict';
function checkEnvironment(env) {
  assert(env);
  for (const key of ['NODE_OPTIONS', 'NODE_PATH', 'LD_PRELOAD', 'LD_LIBRARY_PATH', 'GCONV_PATH', 'MALLOC_TRACE'])
    assert(!Object.hasOwn(env, key), key);
  assert.equal(env.NODE_USE_SYSTEM_CA, '1');
  assert.equal(env.KEEP, 'ok');
}
for (const name of ['execFileSync', 'spawnSync']) {
  const run = cp[name];
  cp[name] = (file, args, options) => {
    if (options.env?.KEEP || process.env.KEEP) checkEnvironment(options.env);
    if (['/usr/sbin/runuser', '/usr/bin/systemd-run', '/usr/bin/systemctl', '/usr/bin/docker',
         '/usr/bin/apt-get', '/usr/bin/curl', '/usr/bin/mount', '/usr/bin/dpkg-query',
         '/usr/bin/findmnt', '/usr/bin/xz', '/usr/sbin/zfs', '/usr/bin/setfacl',
         '/usr/sbin/quotaon', '/usr/sbin/repquota', '/usr/sbin/setquota'].includes(file))
      return 'accepted';
    return run(file, args, options);
  };
}
const spawn = cp.ChildProcess.prototype.spawn;
cp.ChildProcess.prototype.spawn = function(options) {
  if (options.env?.KEEP || process.env.KEEP) {
    checkEnvironment(options.env);
    checkEnvironment(Object.fromEntries(options.envPairs.map(pair => pair.split('='))));
  }
  return spawn.call(this, options);
};
""")
        boot.write_text(f"""
import assert from 'node:assert/strict';
import {{createRequire}} from 'node:module';
import {{execFileSync, spawnSync, execSync, execFile, spawn, fork, exec}} from 'node:child_process';
import {{once}} from 'node:events';
import {{setupRuntimeRecoveryArgs, runSetupRecoveryCommand}} from '{scripts}/setup-runtime-recovery.mjs';
import {{runServerSetupChild}} from '{scripts}/server-setup-child.mjs';
const guarded = globalThis[Symbol.for('latex-renderer.runRecovery')];
const denied = fn => assert.throws(fn, /Denied recovery/);
import {{serverSetupIngressCheckArgs}} from '{scripts}/nginx.mjs';
const nginx = serverSetupIngressCheckArgs('/etc/latex-renderer/ingress-nginx.conf');
const policyCwd = {{cwd: '/opt/latex-renderer/updater/host-mutation-v1'}};
assert.equal(execFileSync('/usr/bin/systemd-run', nginx, policyCwd), 'accepted');
assert.equal(runSetupRecoveryCommand('/usr/bin/systemd-run', nginx, {{}}), 'accepted');
denied(() => execFileSync('/usr/bin/systemd-run', nginx.toSpliced(-4, 0, '--property=ExecStart=/usr/bin/id')));
denied(() => execFileSync('/usr/bin/systemd-run', nginx.with(-4, '/usr/bin/id')));
const setup = setupRuntimeRecoveryArgs('/opt/latex-renderer/releases/first', 1000, 'classic', 'restore');
setup[setup.indexOf('/usr/local/bin/node') + 1] = '{scripts}/setup-runtime-recovery.mjs';
for (const argv of [nginx, setup]) {{
  const launch = args => runSetupRecoveryCommand('/usr/bin/systemd-run', args, {{}});
  assert.equal(launch(argv), 'accepted');
  denied(() => launch(argv.filter(arg => !arg.startsWith('--property='))));
  argv.forEach((arg, i) => {{
    if (!arg.startsWith('--property=')) return;
    denied(() => launch(argv.toSpliced(i, 1)));
    denied(() => launch(argv.toSpliced(i, 0, arg)));
    denied(() => launch(argv.with(i, arg.split('=').slice(0, 2).join('=') + '=root')));
  }});
}}
const bind = setup.findIndex(arg => arg.startsWith('--property=BindReadOnlyPaths='));
denied(() => runSetupRecoveryCommand('/usr/bin/systemd-run',
  setup.with(bind, '--property=BindReadOnlyPaths=/run/user/1001'), {{}}));
const unit = 'latex-renderer-worker.service';
for (const args of [['start', 'user@1000.service'], ['daemon-reload'], ['restart', unit],
    ['show', '--property=MainPID', '--value', unit], ['is-active', '--quiet', unit],
    ['show', '--property=LoadState', '--value', 'cloudflared.service'],
    ['disable', '--now', 'latex-renderer-engine-idle.timer']])
  assert.equal(execFileSync('/usr/bin/systemctl', args), 'accepted');
for (const args of [['edit', unit], ['start', 'sshd.service'], ['start', 'cloudflared.service'], ['stop', 'user@1000.service'],
    ['start', '--root=/var', unit], ['restart', unit, 'other.service'], ['show', '*'], ['start']])
  denied(() => execFileSync('/usr/bin/systemctl', args));
const worker = ['-u', 'latex-render-worker', '--', '/usr/bin/env', '-i', 'HOME=/var/lib/latex-render-worker'];
const catalog = ['--disable', '--proto', '=http,https', '--proto-redir', '=http,https', '--globoff',
  '--fail', '--location', '--retry', '3', '--retry-delay', '1', '--connect-timeout', '10',
  '--max-time', '30', '--silent', '--show-error', '--output', '/work/tlpdb.xz', '--',
  'https://example.org/tlpkg/texlive.tlpdb.xz'];
for (const [file, ...args] of [
    ['/usr/bin/apt-get', 'update'],
    ['/usr/bin/apt-get', 'install', '-y', '--no-install-recommends', 'e2fsprogs', 'quota'],
    ['/usr/bin/curl', ...catalog],
    ['/usr/bin/curl', '--disable', '--silent', '--show-error', '--fail', '--noproxy', '*', '--unix-socket',
     '/run/user/1000/docker.sock', 'http://localhost/v1.48/images/sha256%3A' + 'a'.repeat(64) + '/json?manifests=true'],
    ['/usr/bin/mount', '--bind', '--no-canonicalize', '/run/lock-a', '/run/lock-b'],
    ['/usr/bin/dpkg-query', '-W', '-f=${{db:Status-Status}}', 'n624-latex'],
    ['/usr/bin/findmnt', '--mountpoint', '/data', '--noheadings', '--output', 'SOURCE'],
    ['/usr/bin/xz', '-dc', '--', '/work/tlpdb.xz'],
    ['/usr/sbin/zfs', 'get', '-Hp', '-o', 'value', 'quota', 'pool/storage'],
    ['/usr/bin/setfacl', '-d', '--set', 'u::rwx,u:1000:rwx,u:101000:rwx,g::---,m::rwx,o::---', '.'],
]) {{
  assert.equal(execFileSync(file, args), 'accepted');
  denied(() => execFileSync(file, [...args, '--config=/etc/other']));
}}
for (const [file, ...args] of [
    ['/usr/sbin/quotaon', '-p', '-P', '/'],
    ['/usr/sbin/repquota', '-P', '-n', '-v', '-O', 'csv', '/'],
    ['/usr/sbin/setquota', '-P', '1847', '0', '40', '0', '40', '/'],
    ['/usr/sbin/setquota', '-F', 'xfs', '-P', '1847', '0', '40', '0', '40', '/'],
]) {{
  assert.equal(execFileSync(file, args), 'accepted');
  for (const target of ['relative', '/opt/x/../latex-renderer/current'])
    denied(() => execFileSync(file, args.with(-1, target)));
}}
denied(() => execFileSync('/usr/bin/xz', ['-dc', '--', '/']));
for (const option of ['-o', '-oDir=/etc', '--option', '--option=Dir=/etc', '-c', '-c/etc/other', '--config-file'])
  denied(() => execFileSync('/usr/bin/apt-get', ['update', option, '/etc/other']));
for (const option of ['-K', '--config', '--config=/etc/other', '-o/opt/latex-renderer/current/example'])
  denied(() => execFileSync('/usr/bin/curl', [option, ...catalog]));
denied(() => execFileSync('/usr/bin/curl', catalog.with(-3, '/opt/x/../latex-renderer/current')));
denied(() => execFileSync('/usr/bin/dpkg-query', ['-W', '--admindir=/etc', 'n624-latex']));
denied(() => execFileSync('/usr/bin/mount', ['-T', '/etc/other', '/data']));
denied(() => execFileSync('/usr/bin/findmnt', ['--tab-file', '/etc/other']));
assert.equal(execFileSync('/usr/sbin/runuser', [...worker, '/usr/bin/docker', 'info']), 'accepted');
assert.equal(execFileSync('/usr/sbin/runuser', [...worker, '/usr/bin/docker', 'info'], policyCwd), 'accepted');
const docker = '/usr/bin/docker';
// The manager streams the verified image to the worker's Docker over stdin.
assert.equal(execFileSync('/usr/sbin/runuser', [...worker, docker, 'image', 'load']), 'accepted');
denied(() => execFileSync(docker, ['image', 'load']));
denied(() => execFileSync('/usr/sbin/runuser', [...worker.with(1, 'root'), docker, 'image', 'load']));
for (const call of [args => execFileSync(docker, args), args => execFileSync('/usr/sbin/runuser', [...worker, docker, ...args])]) {{
  assert.equal(call(['--host', 'unix:///run/user/1000/docker.sock', 'image', 'inspect', 'sha256:abc']), 'accepted');
  assert.equal(call(['info', '--format', '{{{{json .SecurityOptions}}}}']), 'accepted');
  assert.equal(call(['ps', '-a', '--format', '{{{{.Names}}}}']), 'accepted');
  assert.equal(call(['image', 'save', '--', 'sha256:abc']), 'accepted');
  const build = ['build', '--metadata-file', '/work/metadata.json', '--no-cache', '--pull',
    '--file', '/work/Dockerfile.base', '--build-arg', 'TEXLIVE_REPOSITORY=https://example.org',
    '--build-arg', 'TEXLIVE_INSTALLER_SHA512=' + 'a'.repeat(128), '--build-arg',
    'TEXLIVE_PROFILE_KIND=language-neutral-maximal', '--tag', 'renderer:base', '/work'];
  assert.equal(call(build), 'accepted');
  denied(() => call(build.with(2, '--config=/etc/other')));
  denied(() => call(['pull', '--config=/etc/other']));
  denied(() => call(['info', '--context', 'other']));
  denied(() => call(['image', 'inspect', 'image', '--host=tcp://example.org']));
  denied(() => call(['run', '-v/data:/data', 'image']));
  for (const args of [['exec', 'id'], ['plugin', 'ls'], ['image', 'load', '--input', '/data/archive'],
                      ['--host', 'unix:///run/user/1000/docker.sock', 'image', 'load'], ['run', '--entrypoint', '/bin/sh', 'image'],
                      ['run', '--entrypoint', '/bin/sh', 'image', '/bin/sh'], ['run', 'image', '--entrypoint=bash'],
                      ['run', '--entrypoint', 'find', 'image', 'sh'], ['run', 'image', 'env'], ['run', 'image', '/bin/./bash']])
    denied(() => call(args));
  for (const path of ['/opt//latex-renderer/current', '/opt/x/../latex-renderer/updater',
                      '/usr/local/./bin/node', '/proc//self/./exe', '{self.root}/node-link']) {{
    denied(() => call(['run', '-v', path + ':/data']));
    denied(() => call(['run', '-v', '/data:' + path]));
    denied(() => call(['run', '-v' + path + ':/data:ro']));
    denied(() => call(['run', '--mount', 'type=bind,source=' + path + ',target=/data']));
    denied(() => call(build.with(-1, path)));
    denied(() => call(['build', '--opt=src=' + path]));
  }}
}}
import {{recoveryInventory, collectDocumentRequirementsInventory}} from '{scripts}/document-requirements-inventory.mjs';
import {{brotliDecompressSync, crc32}} from 'node:zlib';
const capture = args => {{
  assert.equal(execFileSync('/usr/sbin/runuser', [...worker, docker, ...args]), 'accepted');
  const tool = args[args.indexOf('--entrypoint') + 1];
  if (tool === 'tlmgr') return 'name: collection-langtest\\n';
  if (tool === 'fc-list') return args.at(-1).startsWith('font')
    ? 'font\\tExample\\tRegular\\t41\\nfont\\tExample\\tBold\\t41\\n' : 'Example,Example\\n';
  if (args.includes('*.sty')) return args.includes('*.cls') ? 'sample.sty\\n' : 'package\\tsample.sty\\n';
  if (args.includes('*.tfm')) return 'metric\\tz.tfm\\nmetric\\ta.tfm\\nmetric\\ta.tfm\\n';
  if (args.includes('*.fd')) return 'nfss\\tOT1cmr.fd\\n';
  return '';
}};
assert.deepEqual(await recoveryInventory('image', capture), {{packages: 'collection-langtest\\nsample\\n', fonts:'Example\\n'}});
const document = JSON.parse(await collectDocumentRequirementsInventory('image', capture));
assert.equal(document.version, 3);
const rows = brotliDecompressSync(Buffer.from(document.entries, 'base64'));
assert.equal(document.crc32, crc32(rows));
assert.equal(rows.toString(), 'distribution\\tcollection-langtest\\npackage\\tsample\\n' +
  'metric\\ta.tfm\\nmetric\\tz.tfm\\nnfss\\tOT1cmr.fd\\nfont\\tExample\\tRegular,Bold\\t41\\n');
const engine = [...worker, '/usr/bin/systemctl', '--user', 'start', 'docker.service'];
denied(() => execFileSync('/usr/sbin/runuser', engine));
assert.equal(guarded.spawnAsUser(engine, {{}}), 'accepted');
denied(() => guarded.spawnAsUser(engine.with(-1, 'other.service'), {{}}));
for (const api of [createRequire(import.meta.url)('child_process'),
                   {{execFileSync, spawnSync, execSync, execFile, spawn, fork, exec}}]) {{
  assert.equal(api.spawnSync('/usr/bin/id', ['-u']).status, 0);
  assert.equal(Number(api.execFileSync('/usr/bin/id', ['-u'])), process.getuid());
  for (const launch of [api.execFileSync, api.spawnSync, api.spawn, api.execFile]) {{
    for (const [file, ...args] of [
      ['id'], ['/usr/bin/true'], ['/usr/local/bin/node'], ['/proc/self/exe'], ['/proc/self/fd/3'],
      ['/bin/sh', '/missing'], ['/bin/sh', '-c', 'true'], ['/usr/bin/python3', '-c', 'pass'],
      ['/usr/bin/id', '/opt/latex-renderer/current/entry'], ['/usr/bin/id', '--x=/opt/latex-renderer/updater/test'],
      ['/usr/bin/id', '/usr/local/bin/node'], ['/usr/bin/id', '/proc/123/exe'],
      ['/usr/bin/id', 'key=/opt/./latex-renderer/updater'], ['/usr/bin/id', '--file=//usr/local/bin/../bin/node'],
      ['/usr/bin/id', 'a=/proc/123/../self/exe'], ['/usr/bin/id', '{self.root}/node-link'],
      ['/usr/local/bin/./node'], ['/proc//self/exe'], ['{self.root}/node-link'],
      ['/usr/sbin/runuser', '-u', 'latex-render-worker', '--', '/usr/bin/id', '/usr/bin/docker'],
      ['/usr/bin/systemd-run', '--pipe', '/usr/bin/id'], ['/usr/bin/flock', '3', '/bin/sh', '/missing'],
    ]) denied(() => launch(file, args));
    denied(() => launch('/usr/bin/id', [], {{shell:true}}));
  }}
  denied(() => api.execSync('true'));
  denied(() => api.exec('true'));
  denied(() => api.fork('{scripts}/child.mjs'));
}}
assert.equal((await once(spawn('/usr/bin/id', ['-u']), 'close'))[0], 0);
denied(() => process.execve('/usr/bin/true', ['/usr/bin/true'], {{}}));
denied(() => runSetupRecoveryCommand('/usr/bin/env', [], {{}}));
await assert.rejects(runServerSetupChild('/usr/bin/env', [], '', {{timeoutMs:1000}}), /Denied/);
const dirty = {{
  KEEP:'ok', NODE_USE_SYSTEM_CA:'1', NODE_OPTIONS:'--import=/missing', NODE_PATH:'/private',
  LD_PRELOAD:'/missing', LD_LIBRARY_PATH:'/private', GCONV_PATH:'/private', MALLOC_TRACE:'/private',
}};
for (const options of [{{env: dirty}}, undefined]) {{
  if (!options) Object.assign(process.env, dirty);
  execFileSync('/usr/bin/id', ['-u'], options);
  spawnSync('/usr/bin/id', ['-u'], options);
  runSetupRecoveryCommand('/usr/bin/id', ['-u'], options);
  for (const api of [spawn, execFile, guarded.spawnSystem])
    assert.equal((await once(api('/usr/bin/id', ['-u'], options), 'close'))[0], 0);
  await runServerSetupChild('/usr/bin/id', ['-u'], '', {{timeoutMs:1000, environment:dirty}});
}}
assert.equal(dirty.NODE_PATH, '/private');
assert.equal(process.env.NODE_PATH, '/private');
for (const key of Object.keys(dirty)) delete process.env[key];
for (const name of ['wait-rootless-docker', 'configure-renderer-storage-acl'])
  assert.throws(() => guarded(['{scripts}/' + name + '.sh'], {{}}, '/bin/sh'), /shell include/);
denied(() => guarded(['{scripts}/other.sh'], {{}}, '/bin/sh'));
for (const name of ['resolve-texlive-snapshot', 'generate-texlive-profile',
                    'smoke-test-renderer-basic', 'smoke-test-renderer-engines'])
  assert.throws(() => guarded.shellArgs(['{scripts}/' + name + '.sh']), /shell include/);
const args = guarded.shellArgs(['{scripts}/build-language-runtime.sh']);
assert.equal(execFileSync('/bin/sh', args).toString(), 'checked');
assert.equal((await once(spawn('/bin/sh', args, {{env: {{}}}}), 'close'))[0], 0);
// Exercise path scanning independently of the system tool option allowlists.
for (const path of ['/opt//latex-renderer/current', '/opt/x/../latex-renderer/updater',
                    '/usr/local/./bin/node', '/proc//self/./exe', '{self.root}/node-link']) {{
  for (const field of ['-v' + path + ':/data:ro', '-o' + path, '-C' + path, '--opt=' + path,
                       'key=' + path, '/data:' + path, '--mount=type=bind,source=' + path + ',dst=/data'])
    denied(() => execFileSync('/bin/sh', [...args, 'safe', field]));
}}
denied(() => execFileSync('/bin/sh', ['-c', 'echo unchecked', args[2]]));
guarded(['{scripts}/restore-managed-runtime.sh', '--check-initial-image'], {{
  env: {{EXPECTED:process.execPath}},
}}, '/bin/sh');
guarded(['{scripts}/child.mjs'], {{env: {{
  NODE_USE_SYSTEM_CA:'1', NODE_OPTIONS:'--import=/missing', NODE_PATH:'/private',
  LD_PRELOAD:'/missing', LD_LIBRARY_PATH:'/private', GCONV_PATH:'/private', MALLOC_TRACE:'/private',
}}}});
""")

        def check_snapshot(_, argv, env):
            result = self.run_snapshot(argv, env, before=stub)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.selected.rename(str(self.selected) + ".old")
            shutil.copyfile(os.environ["FIXTURE_NODE"], self.selected)
            self.selected.chmod(0o755)
            result = self.run_snapshot(argv, env)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("Selected Node generation changed", result.stderr)

        launch.side_effect = check_snapshot
        runtime.main(["host-boot", "auth"])

    def test_boot_checks_release_dependencies_and_pins_current(self):
        launch = self.capture_launch()
        boot, release, dep = self.boot_fixture()
        selected = self.root / "current"
        scripts = release / "deploy/scripts"
        auth = self.write(scripts / "configure-authentication.mjs")
        setup = self.write(scripts / "server-setup-initial-host.mjs")
        legacy = self.write(scripts / "server-setup-recovery.mjs")
        module = self.write(release / "packages/server-setup-core/src/index.mjs")
        link = release / "node_modules/dependency"
        for action in ("auth", "finish"):
            for path in (auth, setup, legacy, module, dep):
                with self.subTest(action=action, path=path):
                    path.chmod(0o664)
                    with self.assertRaisesRegex(ValueError, "sealed root-owned"):
                        runtime.main(["host-boot", action])
                    path.chmod(0o644)
                    self.host.owners[str(path)] = 1000
                    with self.assertRaisesRegex(ValueError, "sealed root-owned"):
                        runtime.main(["host-boot", action])
                    del self.host.owners[str(path)]
        link.unlink()
        link.symlink_to(os.path.relpath(boot, link.parent))
        with self.assertRaisesRegex(ValueError, "dependency link"):
            runtime.main(["host-boot", "auth"])
        link.unlink()
        link.symlink_to(".pnpm/dependency")
        launch.assert_not_called()
        prepare = runtime.prepare_exec

        def switch(*args):
            selected.unlink()
            selected.symlink_to("releases/other")
            return prepare(*args)

        for action in ("auth", "finish"):
            with patch.object(runtime, "prepare_exec", side_effect=switch):
                runtime.main(["host-boot", action])
            self.assertEqual(launch.call_args.args[1][-3:], [str(boot), action, str(release)])
            selected.unlink()
            selected.symlink_to(release)

    def test_refresh_before_migration_requires_the_direct_node_link(self):
        launch = self.capture_launch()
        node = self.write("host-runtime/bin/node", mode=0o755)
        self.compatible_release(self.root / "releases/v1")
        (self.root / "current").symlink_to("releases/v1")
        local = self.root / "local"
        local.mkdir()
        alias = local / "node"
        alias.symlink_to(node)
        (local / "corepack").symlink_to(self.package(node.parent.parent))
        for options in ([], ["--recover"]):
            runtime.main(["runtime-refresh", *options])
            self.assertEqual(launch.call_args.args[1][0], str(node))
        launch.reset_mock()
        alias.unlink()
        alias.symlink_to(self.write("other/node", mode=0o755))
        runtime.main(["runtime-refresh"])
        launch.assert_not_called()
        alias.unlink()
        alias.symlink_to(node)
        (self.root / "host-runtime/active").symlink_to(".")
        with self.assertRaisesRegex(ValueError, "Missing managed runtime selector"):
            runtime.main(["runtime-refresh"])
        launch.assert_not_called()

    def test_refresh_can_repair_an_unusable_active_runtime(self):
        launch = self.capture_launch()
        node, _, _ = self.updater()
        node.unlink()
        confirmed = self.write("host-runtime/bin/node", mode=0o755)
        (self.root / "host-runtime/confirmed").symlink_to(".")
        self.compatible_release(self.root / "releases/v1")
        (self.root / "current").symlink_to("releases/v1")
        for options in ([], ["--recover"]):
            runtime.main(["runtime-refresh", *options])
            self.assertEqual(launch.call_args.args[1][0], str(confirmed))

    def test_checks_ownership_and_mode_of_ancestors_and_file(self):
        executable = self.write("local/bin/node", mode=0o755)
        with runtime.open_sealed(str(executable), executable=True) as (path, fd):
            self.assertEqual(path, str(executable))
            self.assertFalse(os.get_inheritable(fd))
        for entry in (self.root / "local", executable):
            with self.subTest(entry=entry):
                self.host.owners[str(entry)] = 1000
                with self.assertRaisesRegex(ValueError, "sealed root-owned"):
                    with runtime.open_sealed(str(executable)):
                        self.fail("Expected host ownership check")
                del self.host.owners[str(entry)]
                entry.chmod(0o2775)
                with self.assertRaisesRegex(ValueError, "sealed root-owned"):
                    with runtime.open_sealed(str(executable)):
                        self.fail("Expected host mode check")
                entry.chmod(0o755)

    def test_rejects_effective_acl_write(self):
        executable = self.write("tools/node", mode=0o755)
        directory = executable.parent
        # Linux POSIX access ACL with a writable named-user entry and mask.
        acl = struct.pack("<I", 2) + b"".join(
            struct.pack("<HHI", tag, permissions, uid)
            for tag, permissions, uid in (
                (1, 7, 0xffffffff), (2, 7, os.getuid()), (4, 5, 0xffffffff),
                (16, 7, 0xffffffff), (32, 5, 0xffffffff),
            )
        )
        os.setxattr(directory, "system.posix_acl_access", acl)
        with self.assertRaisesRegex(ValueError, "sealed root-owned"):
            with runtime.open_sealed(str(executable)):
                self.fail("Expected ACL validation")

    def test_rejects_noncanonical_and_special_paths(self):
        plain = self.write("bin/tool")
        fifo = self.root / "fifo"
        os.mkfifo(fifo)
        for path in (str(fifo), str(self.root / "bin"), f"{plain}/", f"{plain.parent}/./tool",
                     f"{plain.parent}/../bin/tool", f"/{plain}", "/proc/self/exe", "bin/tool"):
            with self.subTest(path=path), self.assertRaises(ValueError):
                with runtime.open_sealed(path):
                    self.fail("Expected canonical regular file check")
        with self.assertRaisesRegex(ValueError, "not executable"):
            with runtime.open_sealed(str(plain), executable=True):
                self.fail("Expected executable check")

    def test_checks_directory_links_and_file_identity(self):
        tool = self.write("bin/tool", mode=0o755)
        alias = self.root / "tools"
        alias.symlink_to("bin")
        with self.assertRaises(ValueError), runtime.open_sealed(str(alias / "tool")):
            self.fail("Expected a regular directory")
        replacement = self.write("bin/other", mode=0o755)
        original = os.open

        def replace_before_open(name, flags, **options):
            if name == "tool":
                replacement.replace(tool)
            return original(name, flags, **options)

        with patch.object(self.host, "open", side_effect=replace_before_open):
            with self.assertRaisesRegex(ValueError, "changed"), runtime.open_sealed(str(tool)):
                self.fail("Expected file identity check")

    def test_release_pointer_requires_a_direct_generation(self):
        script = self.write("releases/v1/tool.mjs")
        alias = self.root / "current"
        alias.symlink_to("releases/v1")
        entry = str(alias / script.name)
        links = runtime.release_links(str(self.root))
        with runtime.open_sealed(entry, links=links) as (resolved, _):
            self.assertEqual(resolved, str(script))
        with self.assertRaises(ValueError), runtime.open_sealed(entry):
            self.fail("Expected explicit link policy")
        self.host.owners[str(alias)] = 1000
        with self.assertRaisesRegex(ValueError, "root-owned host link"), runtime.open_sealed(entry, links=links):
            self.fail("Expected root-owned release pointer")
        del self.host.owners[str(alias)]
        for target in ("./releases/v1", "releases/v1/..", "releases/v1/subdir", "/proc/self"):
            alias.unlink()
            alias.symlink_to(target)
            with self.subTest(target=target), self.assertRaises(ValueError):
                with runtime.open_sealed(entry, links=links):
                    self.fail("Expected direct release pointer")

    def test_managed_runtime_selects_active_or_confirmed_generation(self):
        host_runtime = self.root / "host-runtime"
        active = "node-26.13.0-corepack-0.34.6"
        confirmed = "node-24.20.0-corepack-0.34.1"
        for generation, pointer in ((active, "active"), (confirmed, "confirmed")):
            (host_runtime / generation).mkdir(parents=True)
            (host_runtime / pointer).symlink_to(generation)
        self.assertEqual(runtime.managed_runtime(app=str(self.root)), (
            str(host_runtime / active / "bin/node"), str(host_runtime / active / "corepack"), "0.34.6",
        ))
        self.assertEqual(runtime.managed_runtime(app=str(self.root), confirmed=True)[2], "0.34.1")
        (host_runtime / "active").unlink()
        for target in ("active", "node-23.0.0-corepack-0.34.6", "./" + active, active + "/bin"):
            (host_runtime / "active").symlink_to(target)
            with self.assertRaisesRegex(ValueError, "recognized host runtime"):
                runtime.managed_runtime(app=str(self.root))
            (host_runtime / "active").unlink()
        (host_runtime / "active").symlink_to(".")
        self.assertEqual(runtime.managed_runtime(app=str(self.root)),
                         (str(host_runtime / "bin/node"), str(host_runtime / "corepack"), None))

    def test_corepack_dispatch_checks_initial_and_active_layouts(self):
        launch = self.capture_launch()
        root = self.root / "host-runtime"
        manifest = self.write("host-runtime/node-runtime.json", json.dumps({
            "version": "26.13.0", "corepack": {"version": "0.34.6"},
        }))
        local = self.root / "local"
        local.mkdir()
        active = root / "active"
        for generation in (".", "node-26.13.0-corepack-0.34.6"):
            base = root / generation
            node = self.write(base / "bin/node", mode=0o755)
            entry = self.package(base)
            if generation == ".":
                (local / "node").symlink_to(node)
                (local / "corepack").symlink_to(entry)
                apt = self.write("server/node-runtime.json", '{"corepack":{"version":"0.35.0"}}')
                runtime.main(["corepack-check"])
                apt.unlink()
                runtime.main(["corepack-check"])
                self.assertEqual(launch.call_count, 2)
                launch.reset_mock()
                (local / "corepack").unlink()
                (local / "corepack").symlink_to(active / "corepack/dist/entrypoint.cjs")
                with self.assertRaisesRegex(ValueError, "Unsupported host link"):
                    runtime.main(["corepack-check"])
            active.symlink_to(generation)
            for target in ([root, active] if generation == "." else [active]):
                with self.subTest(generation=generation, target=target):
                    for name, path in (("node", node), ("corepack", entry)):
                        alias = local / name
                        alias.unlink(missing_ok=True)
                        alias.symlink_to(target / path.relative_to(base))
                    runtime.main(["corepack-check"])
                    argv = launch.call_args.args[1]
                    self.assertEqual([argv[0], *argv[-2:]], [str(node), str(entry), "--version"])
                    launch.reset_mock()
            if generation == ".":
                self.write("server/node-runtime.json", '{"corepack":{"version":"0.35.0"}}')
                runtime.main(["corepack-check"])
                launch.reset_mock()
                manifest.chmod(0o664)
                with self.assertRaisesRegex(ValueError, "sealed root-owned"):
                    runtime.main(["corepack-check"])
                manifest.chmod(0o644)
                manifest.write_text('{"corepack":{"version":"0.34.5"}}')
                with self.assertRaisesRegex(ValueError, "package identity"):
                    runtime.main(["corepack-check"])
                manifest.unlink()
                runtime.main(["corepack-check"])  # Legacy copy with just its sealed package.json
                launch.reset_mock()
                active.unlink()
        for name, path in (("node", node), ("corepack", entry)):
            alias = local / name
            alias.unlink()
            alias.symlink_to(root / path.relative_to(base))
            with self.assertRaisesRegex(ValueError, "Unsupported host link"):
                runtime.main(["corepack-check"])
            alias.unlink()
            alias.symlink_to(active / path.relative_to(base))
        launch.assert_not_called()

    def test_corepack_uses_the_declared_entry_and_checks_the_compatibility_link(self):
        entry = self.package()
        root = self.root / "corepack"
        alias = self.root / "compatibility"
        alias.symlink_to("corepack/dist/entrypoint.cjs")
        self.assertEqual(runtime.select_corepack(str(root), "0.34.6", compatibility=str(alias)).entry, str(entry))
        alias.unlink()
        alias.symlink_to("corepack/dist/lib/check.cjs")
        with self.assertRaisesRegex(ValueError, "Unsupported host link"):
            runtime.select_corepack(str(root), "0.34.6", compatibility=str(alias))

    def test_corepack_requires_registered_identity_and_internal_entry(self):
        root = str(self.root / "corepack")
        for metadata in (
            {"name": "other"}, {"version": "0.34.5"}, {"bin": None},
            {"bin": {"corepack": "/dist/entrypoint.cjs"}},
            {"bin": {"corepack": "../tool"}},
            {"bin": {"corepack": "dist//entrypoint.cjs"}},
        ):
            self.package(**metadata)
            with self.subTest(metadata=metadata), self.assertRaises(ValueError):
                runtime.select_corepack(root, "0.34.6")
        self.package()
        with self.assertRaisesRegex(ValueError, "registered Corepack"):
            runtime.select_corepack(root, None)

    def test_corepack_checks_dependencies_and_fails_on_traversal_error(self):
        self.package()
        root = str(self.root / "corepack")
        imported = self.root / "corepack/dist/lib/check.cjs"
        imported.chmod(0o664)
        with self.assertRaisesRegex(ValueError, "sealed root-owned"):
            runtime.select_corepack(root, "0.34.6")
        imported.unlink()
        imported.symlink_to("../entrypoint.cjs")
        with self.assertRaisesRegex(ValueError, "sealed root-owned"):
            runtime.select_corepack(root, "0.34.6")
        imported.unlink()
        with patch.object(self.host, "scandir", side_effect=PermissionError(errno.EACCES, "fixture")):
            with self.assertRaises(PermissionError):
                runtime.select_corepack(root, "0.34.6")

    def test_corepack_metadata_and_entries_require_sealed_regular_files(self):
        entry = self.package()
        package = self.root / "corepack"
        metadata = package / "package.json"
        metadata.chmod(0o666)
        with self.assertRaisesRegex(ValueError, "sealed root-owned"):
            runtime.select_corepack(str(package), "0.34.6")
        metadata.chmod(0o644)
        entry.unlink()
        with self.assertRaises(FileNotFoundError):
            runtime.select_corepack(str(package), "0.34.6")
        entry.symlink_to(self.write("other.cjs"))
        with self.assertRaisesRegex(ValueError, "sealed root-owned"):
            runtime.select_corepack(str(package), "0.34.6")
        entry.unlink()
        entry.mkdir()
        with self.assertRaisesRegex(ValueError, "sealed root-owned"):
            runtime.select_corepack(str(package), "0.34.6")

    def registered_host(self, entry=None):
        if entry is None:
            entry = self.package()
        package = self.root / "corepack"
        node = self.write("bin/node", "#!/bin/sh\necho v24.20.0\n", mode=0o755)
        local = self.root / "local"
        local.mkdir()
        (local / "node").symlink_to("../bin/node")
        (local / "corepack").symlink_to(entry)
        files = {str(path.relative_to(package)): hashlib.sha256(path.read_bytes()).hexdigest()
                 for path in package.rglob("*") if path.is_file()}
        record = self.write("registration.json", json.dumps({
            "node": {"source": "fixture", "version": "24.20.0", "path": str(node),
                     "sha256": hashlib.sha256(node.read_bytes()).hexdigest()},
            "corepack": {"source": "fixture", "version": "0.34.6", "path": str(package), "files": files},
        }))

        return record, local, node, entry

    def test_registered_host_checks_the_verified_package_files_and_node_descriptor(self):
        record, local, node, entry = self.registered_host()
        package = self.root / "corepack"

        def check_launch(fd, argv, env):
            self.assertTrue(os.path.samestat(os.fstat(fd), node.stat()))
            self.assertFalse(os.get_inheritable(fd))
            self.assertEqual([argv[0], *argv[-2:]], [str(node), str(entry), "--version"])
            self.assertEqual({k:v for k,v in env.items() if not k.startswith("LATEX_RENDERER_")}, runtime.service_environment())

        with (patch.object(self.host, "execve", side_effect=check_launch) as launch,
              patch.object(self.host, "fchdir"), patch.object(self.host, "set_inheritable")):
            runtime.check_registered_corepack(str(record), local_bin=str(local))
            node.write_text("updated node")
            with self.assertRaisesRegex(ValueError, "Node.js does not match"):
                runtime.check_registered_corepack(str(record), local_bin=str(local))
            (package / "dist/lib/check.cjs").write_text("updated package")
            with self.assertRaisesRegex(ValueError, "Corepack file"):
                runtime.check_registered_corepack(str(record), local_bin=str(local))
            (package / "dist/lib/check.cjs").unlink()
            with self.assertRaisesRegex(ValueError, "missing registered"):
                runtime.check_registered_corepack(str(record), local_bin=str(local))
            launch.assert_called_once()

    def test_registered_entry_must_match_the_hashed_file(self):
        record, local, _, entry = self.registered_host()
        launch = self.capture_launch()
        replacement = self.write("replacement", "updated entry")
        digest = runtime.sha256

        def check_file(fd):
            result = digest(fd)
            if os.path.samestat(os.fstat(fd), entry.stat()):
                replacement.replace(entry)
            return result

        with patch.object(runtime, "sha256", side_effect=check_file):
            with self.assertRaisesRegex(ValueError, "changed|Corepack entry"):
                runtime.check_registered_corepack(str(record), local_bin=str(local))
        self.assertFalse(replacement.exists())
        launch.assert_not_called()

    def test_registered_package_identity_is_checked_at_launch(self):
        record, local, _, entry = self.registered_host()
        launch = self.capture_launch()
        package = self.root / "corepack"
        prepare = runtime.prepare_exec
        for path in (package / "package.json", package / "dist/lib/check.cjs", entry, package):
            replacement = self.root / "replacement"
            if path.is_dir():
                shutil.copytree(path, replacement)
            else:
                shutil.copyfile(path, replacement)

            def prepare_launch(*args):
                if path.is_dir():
                    path.rename(self.root / "previous")
                replacement.replace(path)
                return prepare(*args)

            with self.subTest(path=path), patch.object(runtime, "prepare_exec", side_effect=prepare_launch):
                with self.assertRaisesRegex(ValueError, "changed during validation"):
                    runtime.check_registered_corepack(str(record), local_bin=str(local))
        launch.assert_not_called()

    def test_registered_dependency_replaced_during_revalidation(self):
        launch = self.capture_launch()
        record, local, _, _ = self.registered_host()
        package = self.root / "corepack"
        dep = package / "dist/lib/check.cjs"
        replacement = self.write("replacement", "different dependency")
        walk = runtime.sealed_tree
        passes = 0

        def swap_after_visit(fd, path, **options):
            nonlocal passes
            if path == str(package):
                passes += 1
            for item in walk(fd, path, **options):
                yield item
                if passes == 2 and path == str(package) and item[0] == str(dep):
                    replacement.replace(dep)

        with patch.object(runtime, "sealed_tree", side_effect=swap_after_visit):
            with self.assertRaisesRegex(ValueError, "changed"):
                runtime.check_registered_corepack(str(record), local_bin=str(local))
        self.assertEqual(passes, 2)
        self.assertFalse(replacement.exists())
        launch.assert_not_called()

    def test_corepack_loads_snapshot_and_rejects_a_swap_at_exec(self):
        launch = self.capture_launch()
        record, local, _, entry = self.registered_host()
        dependency = entry.parent / "lib/check.js"
        (entry.parent / "lib/check.cjs").rename(dependency)
        dependency.write_text("module.exports = 'original';")
        entry.write_text("""
require('fs').writeFileSync(__dirname + '/lib/check.js', "module.exports = 'replacement';");
console.log(require('./lib/check.js'));
""")
        registration = json.loads(record.read_text())
        del registration["corepack"]["files"]["dist/lib/check.cjs"]
        for path in (entry, dependency):
            name = str(path.relative_to(self.root / "corepack"))
            registration["corepack"]["files"][name] = hashlib.sha256(path.read_bytes()).hexdigest()
        record.write_text(json.dumps(registration))

        def check_snapshot(_, argv, env):
            result = self.run_snapshot(argv, env)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(result.stdout.strip(), "original")
            # A second startup must detect the previous run's replacement.
            result = self.run_snapshot(argv, env)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("changed before startup", result.stderr)
            self.assertEqual(result.stdout, "")

        launch.side_effect = check_snapshot
        runtime.check_registered_corepack(str(record), local_bin=str(local))
        launch.assert_called_once()

    def test_large_corepack_manifest_has_bounded_argv_and_no_descriptor_leak(self):
        launch = self.capture_launch()
        entry = self.package()
        for index in range(700):
            self.write(entry.parent / f"file-{index}.cjs", f"module.exports = {index};")
        entry.write_text("""
const fs = require('node:fs');
for (const fd of fs.readdirSync('/proc/self/fd')) {
  try {
    if (fs.readlinkSync('/proc/self/fd/' + fd).includes('verified-modules')) process.exit(2);
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
}
console.log(require('./file-699.cjs'));
""")
        record, local, _, _ = self.registered_host(entry)

        def check_snapshot(_, argv, env):
            self.assertLess(sum(map(len, argv)), 8192)
            result = self.run_snapshot(argv, env)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(result.stdout.strip(), "699")

        launch.side_effect = check_snapshot
        runtime.check_registered_corepack(str(record), local_bin=str(local))
        launch.assert_called_once()

    def test_service_environment_checks_descriptor_count_and_process_identity(self):
        with patch.dict(os.environ, LISTEN_PID="0", LISTEN_FDS="1", LISTEN_FDNAMES="fixture",
                        LISTEN_PIDFDID="1234"):
            with patch.object(self.host, "set_inheritable"):
                self.assertEqual(runtime.prepare_exec({}, ()), {})
            os.environ["LISTEN_PID"] = str(os.getpid())
            for count in ("-1", "1a", "10000000000000000000000000"):
                os.environ["LISTEN_FDS"] = count
                with self.assertRaises(ValueError):
                    runtime.prepare_exec({}, ())

    def test_boot_exec_preserves_activation_and_closes_guard_descriptors(self):
        boot, release, _ = self.boot_fixture()
        probe = """
import assert from 'node:assert/strict';
import { fstatSync } from 'node:fs';
assert.equal(typeof globalThis[Symbol.for('latex-renderer.runRecovery')], 'function');
assert.equal(process.argv[2], 'provision');
assert.equal(process.cwd(), import.meta.dirname);
assert.equal(process.env.NODE_OPTIONS, undefined);
assert(!Object.keys(process.env).some(key => key.startsWith('LATEX_RENDERER_MANIFEST_')));
assert.equal(process.env.LISTEN_PID, String(process.pid));
assert.equal(process.env.LISTEN_FDS, '2');
assert.equal(process.env.LISTEN_FDNAMES, 'fixture:peer');
assert.equal(process.env.LISTEN_PIDFDID, '1234');
console.log(JSON.stringify([process.pid, fstatSync(3).ino, fstatSync(4).ino]));
"""
        boot.write_text(probe)
        # Exercise multiple manifest parts with independently hashed entries.
        for i in range(1600):
            self.write(boot.parent / f"module-{i}.mjs", str(i))
        self.check_boot_activation("guarded")
        self.legacy_release(release, "1.7.2")
        boot.write_text(probe.replace("'function'", "'undefined'").replace("'provision'", "'auth'"))
        self.check_boot_activation("legacy")

    def check_boot_activation(self, mode):
        left, right = socket.socketpair()
        with left, right:
            with subprocess.Popen(
                ["/usr/bin/python3", "-I", "-B", "-S", __file__, "exec-boot", str(self.root),
                 str(left.fileno()), str(right.fileno()), mode],
                stdout=subprocess.PIPE, pass_fds=(left.fileno(), right.fileno()),
            ) as child:
                stdout, _ = child.communicate(timeout=10)
                self.assertEqual(child.returncode, 0)
                self.assertEqual(json.loads(stdout), [child.pid, os.fstat(left.fileno()).st_ino,
                                                      os.fstat(right.fileno()).st_ino])

    def test_exec_keeps_pid_socket_and_the_selected_script_and_cwd(self):
        script = self.write("releases/first/tool.mjs", """
import { fstatSync, readdirSync, readlinkSync } from 'node:fs';
const retained = readdirSync('/proc/self/fd').flatMap(fd => {
  try { return [readlinkSync('/proc/self/fd/' + fd)]; } catch { return []; }
}).filter(target => target.startsWith(process.cwd() + '/') || target.includes('verified-modules'));
let extra;
try { fstatSync(100); extra = true; } catch (error) { extra = error.code; }
console.log(JSON.stringify({
  pid: process.pid, cwd: process.cwd(), script: process.argv[1],
  data: process.argv[2], listen: process.env.LISTEN_PID, count: process.env.LISTEN_FDS,
  names: process.env.LISTEN_FDNAMES, pidfd: process.env.LISTEN_PIDFDID,
  socket: String(fstatSync(3, { bigint: true }).ino),
  retained, peer: String(fstatSync(4, { bigint: true }).ino),
  inherited: String(fstatSync(99, { bigint: true }).ino), extra, options: process.env.NODE_OPTIONS ?? null
}));
""")
        self.write("releases/second/tool.mjs", "process.exit(9)")
        (self.root / "current").symlink_to("releases/first")
        activation, peer = socket.socketpair()
        with activation, peer, open(os.devnull, "rb") as extra:
            command = ["/usr/bin/python3", "-I", "-B", "-S", __file__, "exec-node",
                       str(self.root), str(activation.fileno()), str(peer.fileno()), str(extra.fileno())]
            with subprocess.Popen(command, stdout=subprocess.PIPE,
                                  pass_fds=(activation.fileno(), peer.fileno(), extra.fileno())) as process:
                stdout, _ = process.communicate(timeout=10)
                self.assertEqual(process.returncode, 0)
                self.assertEqual(json.loads(stdout), {
                    "pid": process.pid, "cwd": str(script.parent), "script": str(script), "data": "fixture",
                    "listen": str(process.pid), "count": "2", "names": "fixture:peer", "pidfd": "1234",
                    "peer": str(os.fstat(peer.fileno()).st_ino), "retained": [],
                    "inherited": str(os.fstat(extra.fileno()).st_ino),
                    "socket": str(os.fstat(activation.fileno()).st_ino), "extra": "EBADF", "options": None,
                })


def exec_boot(root, activation, peer, mode):
    runtime.APP = root
    runtime.os = HostFixture(root)
    os.dup2(int(activation), 3, inheritable=True)
    os.dup2(int(peer), 4, inheritable=True)
    os.environ.update(LISTEN_PID=str(os.getpid()), LISTEN_FDS="2", LISTEN_FDNAMES="fixture:peer",
                      LISTEN_PIDFDID="1234", NODE_OPTIONS="--trace-warnings")

    if mode == "legacy":
        del os.environ["NODE_OPTIONS"]  # Cleared by the unit.

    def start(node, argv, environment):
        assert "LATEX_RENDERER_MANIFEST_1" in environment
        for name in os.listdir("/proc/self/fd"):
            fd = int(name)
            if fd > 4:
                try:
                    assert os.get_inheritable(fd) == (name in environment["LATEX_RENDERER_GENERATION_FDS"].split(","))
                except OSError as error:
                    if error.errno != errno.EBADF:
                        raise
        os.execve(node, argv, environment)

    runtime.os.execve = start
    runtime.main(["host-boot", "auth" if mode == "legacy" else "provision"])


def exec_node(root, activation, peer, extra):
    node = root + "/node"
    shutil.copyfile(os.environ["FIXTURE_NODE"], node)
    os.chmod(node, 0o755)
    runtime.os = HostFixture(root, node)
    os.dup2(int(extra), 99, inheritable=True)
    os.dup2(int(extra), 100, inheritable=True)
    os.dup2(int(activation), 3, inheritable=True)
    os.dup2(int(peer), 4, inheritable=True)
    os.environ.update(LISTEN_PID=str(os.getpid()), LISTEN_FDS="2", LISTEN_FDNAMES="fixture:peer",
                      LISTEN_PIDFDID="1234")
    os.environ["NODE_OPTIONS"] = "--trace-warnings"
    original = runtime.prepare_exec

    def change_selector(*args):
        os.unlink(node)
        os.symlink("releases/second", root + "/next")
        os.replace(root + "/next", root + "/current")
        return original(*args)

    runtime.prepare_exec = change_selector
    tree = runtime.check_code_tree(root + "/releases/first")
    runtime._run_node(node, root + "/current/tool.mjs", ("fixture",),
                      cwd=root + "/current", links=runtime.release_links(root), preserve_fds=(99,), trees=(tree,))


class PreflightFixture(RuntimeFixture):
    def setUp(self):
        super().setUp()
        pf = self.pf = load("prepare-legacy-upgrade")
        self.policy = self.root / "updater/host-mutation-v1"
        self.policy.mkdir(parents=True)
        self.units = self.root / "units"
        self.units.mkdir()
        (self.root / "updater/bootstrap-v1").mkdir()
        self.enterContext(patch.multiple(pf, POLICY=self.policy, RECORD=self.policy / "preflight.json",
                                         APP=self.root, SYSTEM=self.units, LIB=self.root / "libexec",
                                         BACKUP_ENV=self.root / "backup.env"))
        self.write("releases/legacy/.latex-renderer-release.json", '{"version":"1.7.4"}')
        (self.root / "current").symlink_to("releases/legacy")
        self.check_release = runtime.check_recovery_release
        self.enterContext(patch.object(runtime, "check_recovery_release"))
        self.enterContext(patch.object(runtime, "mutation_permissions"))
        self.enterContext(patch.object(runtime, "GH", str(self.write("local/gh", "verified", 0o755))))
        self.write("fixture/mutation-lock.mjs", (SCRIPTS / "mutation-lock.mjs").read_text())
        module = self.write("fixture/host-mutation-boot.mjs", (SCRIPTS / "host-mutation-boot.mjs").read_text()
                            .replace('directory !== "/"', f'directory !== "{self.root}"'))
        self.timer, self.inactive = pf.TRIGGERS[:2]
        self.reset()
        test = self

        class Host(pf.Preflight):
            def __init__(self):
                self.rt = runtime
                self.record = None
                self.package = {"version": MANAGED + "-rc.2", "units": {"test.service.d/policy.conf": "@TOOLS@"}}

            def selection(self):
                if test.problem == "activation":
                    raise pf.Busy("activation")
                return {"current": "verified", "pending": None}

            def idle(self):
                pass

            def admission(self, stack):
                self.record = self.load()
                if not self.record or self.record["phase"] == "complete":
                    self.pending = self.snapshot()
                return {"cgroup": "idle"}

            def units(self, names=pf.UNITS):
                return {name: dict(test.live[name]) for name in names}

            def query(self, slot, pid, ready=False, *, notify=False):
                if notify:
                    return self.state("notify")
                if test.problem == "pending":
                    raise pf.Busy("controller")
                if ready:
                    test.hit("readiness")
                    test.assertEqual(test.mode, self.ready_mode)
                    if test.problem == "timeout":
                        raise TimeoutError()
                return self.state()

            def state(self, action="read", observed=None):
                if action == "pending":
                    return test.mode == "notify"
                if action == "notify":
                    test.mode = "notify"
                    test.hit("state")
                return {"mode": test.mode, "channel": "stable"}

            def check_runtime(self):
                pass

            def stage_verifier(self, stack):
                return lambda: None

            def tools(self):
                return str(test.root / "local")

            def run(self, *args, **options):
                if "--input-type=module" in args:
                    program = args[-1].replace(str(pf.SOURCE / module.name), str(module)).replace(
                        "const [root, uid] = [policyRoot, 0];", f"const [root, uid] = ['{pf.POLICY}', {os.getuid()}];")
                    subprocess.run([os.environ["FIXTURE_NODE"], *args[1:-1], program], check=True, text=True, **options)
                    if json.loads(options["input"])["action"] == "publish":
                        test.hit("publish")

            def read(self, path):
                if path.parent == pf.SOURCE:
                    return (SCRIPTS / path.name).read_bytes()
                return super().read(path)

            def ctl(self, action, *names, **options):
                if action in ("start", "stop"):
                    for name in names:
                        if name == "--no-block":
                            continue
                        if action == "start":
                            test.assertFalse((test.units / (name + ".d/90-update-preflight.conf")).exists())
                        test.live[name]["active"] = action == "start"
                        test.hit("partial-stop" if action == "stop" else "start-" + name)

        self.host_class = Host
        self.atomic = pf.atomic
        self.enterContext(patch.object(pf, "atomic", self.publish))

    def reset(self):
        pf = self.pf
        self.live = {name: {"active": name in (pf.MANAGER, self.timer), "loaded": True,
                            "enabled": "enabled" if name == self.inactive else "disabled", "pid": 42}
                     for name in pf.UNITS}
        self.live[pf.IMAGE]["edges"] = list(pf.DEPENDENTS[:2]) + [pf.PREFIX + "worker.service"]
        self.live[pf.DEPENDENTS[0]]["edges"] = [pf.PREFIX + "standalone-gateway.service"]
        self.live[pf.PREFIX + "worker.service"]["edges"] = list(pf.SOCKETS)
        self.live[pf.PREFIX + "remote-mcp.socket"]["edges"] = [pf.PREFIX + "public-mcp-agent.service"]
        self.mode = "automatic"
        self.crash = self.problem = None
        pf.RECORD.unlink(missing_ok=True)
        for name in ("host-policy-pending.json", "host-policy-verified.json", "preflight-policy.json"):
            (pf.POLICY.parent / name).unlink(missing_ok=True)

    def hit(self, point):
        if self.crash == point:
            self.crash = None
            raise SystemExit("interrupted")

    def publish(self, path, data, mode):
        self.atomic(path, data, mode)
        if path.name == "intent.json":
            self.hit("intent")
        if path == self.pf.RECORD:
            self.hit(json.loads(data)["phase"])
        if path.name == "90-update-preflight.conf":
            self.hit("fence")
        if path.name == "policy.conf":
            self.hit("publish")

    def interrupt(self, host, point, path=None):
        state = self.root / "live.json"
        state.unlink(missing_ok=True)
        pid = os.fork()
        if pid == 0:
            def hit(name):
                if name == point:
                    state.write_text(json.dumps([self.live, self.mode]))
                    os.kill(os.getpid(), signal.SIGKILL)
            self.hit = hit
            if point == "physical":
                os.environ["INTERRUPT_FILE"] = str(path)
            try:
                host().execute()
            except BaseException as error:
                print(repr(error), file=sys.stderr, flush=True)
            os._exit(1)
        _, status = os.waitpid(pid, 0)
        self.assertEqual(os.waitstatus_to_exitcode(status), -signal.SIGKILL)
        self.live, self.mode = json.loads(state.read_text())


class PreflightRegistration(PreflightFixture):
    def setUp(self):
        super().setUp()
        import base64
        pf = self.pf
        self.registration = pf.LIB / "latex-renderer-runtime.json"
        self.node = self.write("local/node", "#!/bin/sh\necho v26.13.0\n", 0o755)
        self.corepack = self.root / "lib/node_modules/corepack"
        self.write(self.corepack / "package.json", json.dumps({
            "name": "corepack", "version": "0.34.6", "bin": {"corepack": "./dist/corepack.js"},
        }))
        self.write(self.corepack / "dist/corepack.js", "entry")
        self.dependency = self.write(self.corepack / "dist/lib.js", "library")
        self.shim = self.root / "local/corepack"
        self.shim.symlink_to("../lib/node_modules/corepack/dist/corepack.js")
        cpu = {"x86_64": "x64", "aarch64": "arm64"}[os.uname().machine]
        node, package = self.root / "node.tar.xz", self.root / "corepack.tgz"
        with tarfile.open(node, "w:xz") as archive:
            archive.add(self.node, arcname=f"node-v26.13.0-linux-{cpu}/bin/node")
        with tarfile.open(package, "w:gz") as archive:
            archive.add(self.corepack, arcname="package")
        self.digest = pf.digest(node.read_bytes())
        self.integrity = base64.b64encode(hashlib.sha512(package.read_bytes()).digest()).decode()
        self.write("server/node-runtime.json", json.dumps({
            "version": "26.13.0", "sha256": {"amd64": self.digest, "arm64": self.digest},
            "corepack": {"version": "0.34.6", "sha512": self.integrity},
        }))
        self.fetch = self.enterContext(patch.object(runtime, "bootstrap_download",
            side_effect=lambda url, path, limit: shutil.copyfile(self.root / Path(path).name, path)))

        self.enterContext(patch.object(pf, "os", self.host))
        self.enterContext(patch.object(installer, "os", self.host))
        self.enterContext(patch.object(self.host, "geteuid", return_value=0))
        self.download = self.enterContext(patch.object(installer, "download",
            side_effect=ValueError("Could not download the pinned GitHub CLI")))
        self.verifier = self.write(runtime.GH, "#!/bin/sh\necho 'gh version 2.98.0'\n", 0o755)
        verifier_hash = pf.digest(self.verifier.read_bytes())
        self.enterContext(patch.dict(installer.BINARY_SHA256, dict.fromkeys(installer.BINARY_SHA256, verifier_hash)))

        class Installed(self.host_class):
            check_runtime = pf.Preflight.check_runtime
            tools = pf.Preflight.tools

            def __init__(self):
                super().__init__()
                self.package.update(version="9.8.7", verifier={os.uname().machine: verifier_hash})

            def stage_verifier(self, stack):
                return stack.enter_context(installer.prepare(runtime, runtime.GH))

        self.installed = Installed

    def test_registers_archive_identities_before_stopping_services(self):
        expected = self.host_class().units()
        self.crash = "started"
        with self.assertRaises(SystemExit):
            self.installed().execute()
        self.assertEqual(self.live, expected)
        registration = json.loads(self.registration.read_bytes())
        self.assertEqual(registration["node"], {
            "path": str(self.node), "source": "sha256-" + self.digest,
            "version": "26.13.0", "sha256": self.pf.digest(self.node.read_bytes()),
        })
        self.assertEqual(registration["corepack"]["source"], "sha512-" + self.integrity)
        self.assertEqual(registration["corepack"]["path"], str(self.corepack))
        self.assertEqual(set(registration["corepack"]["files"]), {"package.json", "dist/corepack.js", "dist/lib.js"})
        self.assertEqual(self.registration.stat().st_mode & 0o777, 0o644)
        self.assertFalse((self.root / "host-runtime").exists())
        self.installed().execute()
        self.assertEqual(self.fetch.call_count, 2)

    def failure_message(self):
        with patch.object(self.pf, "Preflight", return_value=self.installed()), \
                patch.object(runtime, "run_preflight", side_effect=lambda: self.pf.main(runtime)), \
                self.assertRaises(SystemExit) as stopped:
            runtime.cli(["update-preflight"])
        return str(stopped.exception)

    def unavailable(self, reason):
        expected = self.host_class().units()
        message = self.failure_message()
        for text in (reason, str(self.node), str(self.shim), "26.13.0", "0.34.6", self.pf.GUIDE):
            self.assertIn(text, message)
        self.assertNotIn("..", message)
        self.assertEqual(self.live, expected)
        self.assertEqual(self.mode, "automatic")
        self.assertFalse(list(self.units.iterdir()))
        self.assertFalse((self.policy / "intent.json").exists())
        self.assertFalse(self.pf.RECORD.exists())
        self.assertFalse(self.registration.exists())
        self.assertFalse((self.root / "host-runtime").exists())

    def test_requires_matching_node_and_complete_corepack(self):
        original = self.node.read_bytes()
        self.node.write_text("#!/bin/sh\necho v24.20.0\n")
        self.unavailable("Node.js does not match")
        self.assertIn("v24.20.0", self.node.read_text())
        self.node.write_bytes(original)
        self.dependency.write_text("changed")
        self.unavailable("Corepack file")
        self.assertEqual(self.dependency.read_text(), "changed")
        self.dependency.unlink()
        self.unavailable("missing registered files")
        self.shim.unlink()
        self.node.unlink()
        self.unavailable("Corepack launcher")
        self.assertFalse(self.node.exists() or self.shim.exists())

    def test_download_failure_and_unverified_archives(self):
        with patch.object(runtime, "bootstrap_download", side_effect=ValueError("Could not download")):
            self.unavailable("Could not download")
        (self.root / "corepack.tgz").write_bytes(b"incomplete")
        self.unavailable("checksum mismatch")

    def test_retry_on_either_side_of_registration_publication(self):
        def publish(source, target):
            os.link(source, target)
            raise SystemExit("interrupted")

        for action in (SystemExit("interrupted"), publish):
            with patch.object(self.host, "link", side_effect=action), self.assertRaises(SystemExit):
                self.installed().execute()
            self.assertEqual(self.registration.exists(), action is publish)
            self.assertFalse(self.pf.RECORD.exists())
        inode = self.registration.stat().st_ino
        self.fetch.reset_mock()
        self.installed().execute()
        self.fetch.assert_not_called()
        self.assertEqual(self.registration.stat().st_ino, inode)
        self.assertEqual(json.loads(self.pf.RECORD.read_text())["phase"], "complete")

    def test_existing_invalid_registration_is_preserved(self):
        self.write(self.registration, "{}")
        with self.assertRaisesRegex(self.pf.RegistrationError, "registration"):
            self.installed().execute()
        self.fetch.assert_not_called()
        self.assertEqual(self.registration.read_text(), "{}")
        self.assertFalse(self.pf.RECORD.exists())

    def test_reclaims_only_private_runtime_stages_after_sigkill(self):
        def download(url, target, limit):
            self.write(target, "partial")
            self.hit("download")

        with patch.object(runtime, "bootstrap_download", side_effect=download):
            self.interrupt(self.installed, "download")
        stage, = self.root.glob(".preflight-runtime-*")
        self.assertTrue((stage / "node.tar.xz").exists())
        other = self.root / ".preflight-runtime-other123"
        other.mkdir(mode=0o700)
        self.host.owners[str(other)] = 1000
        public = self.root / ".preflight-runtime-open_123"
        public.mkdir(mode=0o755)
        unrelated = self.root / ".preflight-runtime-keep"
        unrelated.mkdir(mode=0o700)
        link = self.root / ".preflight-runtime-link_123"
        link.symlink_to(unrelated)
        self.installed().execute()
        self.assertFalse(stage.exists())
        self.assertTrue(all(path.is_dir() for path in (other, public, unrelated, link)))

    def verifier_failure(self):
        self.verifier.write_text("previous")
        message = self.failure_message()
        self.download.assert_called_once()
        self.assertIn("Could not download the pinned GitHub CLI", message)
        self.assertEqual(self.verifier.read_text(), "previous")
        self.assertFalse(list(self.verifier.parent.glob(".latex-renderer-gh.*")))
        return message

    def test_verifier_download_failure_precedes_policy_and_service_changes(self):
        expected = self.host_class().units()
        self.assertNotIn("still paused", self.verifier_failure())
        self.assertEqual(self.live, expected)
        self.assertEqual(self.mode, "automatic")
        self.assertFalse(list(self.units.iterdir()))
        self.assertFalse((self.policy / "intent.json").exists())
        self.assertFalse(self.pf.RECORD.exists())

    def test_retries_staged_verifier_after_sigkill_before_publication(self):
        machine = os.uname().machine
        cpu = installer.ASSETS[machine][0]
        binary = self.verifier.read_bytes()
        asset = self.root / "gh.tar.gz"
        with tarfile.open(asset, "w:gz") as archive:
            archive.add(self.verifier, arcname=f"gh_{installer.VERSION}_linux_{cpu}/bin/gh")
        self.verifier.write_text("previous")
        self.download.side_effect = lambda url, target, *_: shutil.copyfile(asset, target)
        with (patch.dict(installer.ASSETS, {machine: (cpu, self.pf.digest(asset.read_bytes()))}),
              patch.object(self.host, "fchown")):
            self.interrupt(self.installed, "started")
            stage, = self.verifier.parent.glob(".latex-renderer-gh.*")
            self.assertEqual((stage / "gh").read_bytes(), binary)
            self.assertEqual(self.verifier.read_text(), "previous")
            self.installed().execute()
        self.download.assert_called_once()
        self.assertFalse(stage.exists())
        self.assertEqual(self.verifier.read_bytes(), binary)

    def test_verifier_failure_before_draining_services(self):
        self.crash = "fence"  # First file published, before daemon-reload.
        with self.assertRaises(SystemExit):
            self.installed().execute()
        failure = self.verifier_failure()
        self.assertIn("recorded phase: started", failure)
        self.assertIn("Maintenance fence files are present", failure)
        self.assertIn("services may be stopped", failure)
        self.assertIn(self.pf.RETRY, failure)
        self.assertTrue(self.live[self.pf.MANAGER]["active"])

    def test_retries_tool_checks_on_resume_from_quiesced(self):
        host = self.host_class()
        expected = host.units()
        host.package["version"] = "1.8.0-rc.2"
        self.crash = "quiesced"
        with self.assertRaises(SystemExit):
            host.execute()
        self.assertFalse(self.registration.exists())
        def paused(failure):
            self.assertIn("earlier preflight is still paused", failure)
            self.assertIn("recorded phase: quiesced", failure)
            self.assertIn("services may be stopped", failure)
            self.assertIn(self.pf.RETRY, failure)
            self.assertFalse(any(unit["active"] for unit in self.live.values()))
            self.assertEqual(json.loads(self.pf.RECORD.read_text())["phase"], "quiesced")

        self.dependency.write_text("changed")
        message = self.failure_message()
        paused(message)
        self.assertIn("Corepack file", message)
        self.assertIn(self.pf.GUIDE, message)
        self.dependency.write_text("library")
        original = self.verifier.read_bytes()
        paused(self.verifier_failure())
        self.verifier.write_bytes(original)
        self.installed().execute()
        self.assertEqual(self.live, expected)
        self.assertFalse(list(self.units.glob("*/90-update-preflight.conf")))
        self.assertTrue(self.registration.exists())
        self.assertEqual(json.loads(self.pf.RECORD.read_text())["phase"], "complete")

    def test_new_package_resumes_rc2_with_manual_registration(self):
        pf = self.pf
        self.bootstrap_files()
        self.write(self.policy / "ready", "1\n")
        self.write("server/deploy/scripts/upgrade-updater.mjs")
        self.write("server/deploy/scripts/updater-slot-entry.mjs")
        manual = self.write(self.registration, json.dumps({
            "node": {"source": "verified node", "path": str(self.node), "version": "26.13.0",
                     "sha256": pf.digest(self.node.read_bytes())},
            "corepack": {"source": "verified corepack", "path": str(self.corepack), "version": "0.34.6",
                         "files": {str(p.relative_to(self.corepack)): pf.digest(p.read_bytes())
                                   for p in self.corepack.rglob("*") if p.is_file()}},
        }))
        original = manual.read_bytes(), manual.stat().st_ino
        for phase in (*pf.PHASES, "committed"):
            with self.subTest(phase=phase):
                self.reset()
                host = self.installed()
                host.package["version"] = "1.8.0-rc.2"
                host.package["units"]["test.service.d/policy.conf"] = "previous @TOOLS@"
                self.crash = phase
                read = host.read
                with patch.object(host, "read", side_effect=lambda path:
                                  b"# previous guard" if path == pf.SOURCE / "privileged-runtime.py" else read(path)):
                    if phase == "committed":
                        host.execute()
                    else:
                        with self.assertRaises(SystemExit):
                            host.execute()
                previous = json.loads(pf.RECORD.read_bytes())
                self.assertEqual(previous["package"], "1.8.0-rc.2")
                current = self.installed()
                current.execute()
                record = json.loads(pf.RECORD.read_bytes())
                self.assertEqual((record["phase"], record["package"]), ("complete", "9.8.7"))
                self.assertEqual(record["units"], previous["units"])
                self.assertEqual((pf.LIB / "privileged-runtime.py").read_bytes(),
                                 (SCRIPTS / "privileged-runtime.py").read_bytes())
                self.assertEqual((self.units / "test.service.d/policy.conf").read_text(), record["tools"])
                self.assertTrue(current.installed())
                self.assertEqual((manual.read_bytes(), manual.stat().st_ino), original)
                self.fetch.assert_not_called()
                with runtime.GenerationPins() as pins, patch.object(runtime, "_run_node") as launch:
                    runtime.launch_updater(pins, "bootstrap", ["upgrade", record["package"]])
                    launch.assert_called_once()


class TaggedPreflight(PreflightFixture):
    def test_v175(self):
        self.migrate("1.7.5")

    def test_v176(self):
        self.migrate("1.7.6")

    def test_v177(self):
        self.migrate("1.7.7")

    def test_v178(self):
        self.migrate("1.7.8")

    def migrate(self, version):
        pf = self.pf
        release = self.root / "releases/legacy"
        (release / "deploy").mkdir()
        self.legacy_release(release, version)
        scripts = release / "deploy/scripts"
        policy_source = (scripts / "host-mutation-policy.mjs").read_text()
        self.assertNotIn("host-tools-v1-ready", policy_source)
        launcher = policy_source.split("const bootLauncher = `")[1].split("`;")[0]
        launcher = launcher.replace("${policyRoot}", "/opt/latex-renderer/updater/host-mutation-v1")
        archive = subprocess.check_output(["git", "archive", "v" + version, "deploy/systemd",
                                           "deploy/updater-files.json", "package.json"])
        subprocess.run(["tar", "--no-same-permissions", "-xf", "-", "-C", release], input=archive, check=True)
        for name in (*runtime.BOOTSTRAP_V1, "mutation-lock.mjs"):
            shutil.copy(scripts / name, self.root / "updater/bootstrap-v1" / name)
        node = os.environ["FIXTURE_NODE"]
        commit = subprocess.check_output(["git", "rev-parse", "v" + version + "^{commit}"], text=True).strip()
        # Render the published drop-ins and stage the exact tagged envelope.
        program = f"""
          import {{ stageHostMutationBoot }} from '{scripts}/host-mutation-policy.mjs';
          import {{ stageLegacyUnitPolicy }} from '{SCRIPTS}/host-mutation-policy.mjs';
          import {{ UpdaterSlots, updaterEnvelope }} from '{scripts}/updater-slots.mjs';
          const slots = new UpdaterSlots('{self.root}/updater');
          await slots.nominate(await slots.stage('{release}', await updaterEnvelope('{release}',
            {{ version: '{version}', commit: '{commit}' }})));
          const old = {{}}, current = {{}};
          await stageHostMutationBoot((name, content) => old[name] = content);
          await stageLegacyUnitPolicy((name, content) => current[name] = content);
          console.log(JSON.stringify([old, current]));
        """
        old, current = json.loads(subprocess.check_output([node, "--input-type=module", "-e", program], timeout=15))
        installed = self.root / "initial"
        installed.mkdir()
        for path in (release / "deploy/systemd").iterdir():
            if path.suffix in (".service", ".timer", ".socket", ".path"):
                shutil.copy(path, installed)
        shutil.rmtree(release / "deploy/systemd")
        for name, data in old.items():
            self.write(installed / name, data)
        self.assertIn("ListenStream=", (installed / pf.LISTENER).read_text())
        helper = (scripts / "update-manager-helper-launcher.sh").read_text()
        self.assertIn(str(pf.HELPER), helper)
        self.assertIn("FileDescriptorName=http", (installed / pf.LISTENER).read_text())
        mutation = self.write("protected/mutation.lock", mode=0o440)
        mutation.parent.chmod(0o750)
        compat = self.write("run/mutation.lock")
        compat.parent.chmod(0o1770)
        self.enterContext(patch.multiple(pf, os=self.host, MUTATION=mutation, COMPAT=compat,
                                         HELPER=self.root / "update-staging/update-helper.lock"))
        lstat = Path.lstat

        def metadata(path):
            if path in (mutation, compat, mutation.parent, compat.parent):
                return self.host.host_stat(lstat(mutation if path == compat else path), str(path))
            return lstat(path)

        self.enterContext(patch.object(Path, "lstat", metadata))
        self.enterContext(patch.object(runtime, "check_recovery_release", self.check_release))
        test = self
        selected = json.loads((self.root / "updater/state.json").read_text())

        class Published(self.host_class):
            admission = pf.Preflight.admission
            selection = pf.Preflight.selection
            units = pf.Preflight.units

            def __init__(self):
                super().__init__()
                self.package["units"] = current
                self.gid = 0

            def ctl(self, action, *names, **options):
                if action == "show" and "--all" in names:
                    return "\n\n".join(
                        f"Id={name}\nActiveState={'failed' if unit.get('failed') else 'active' if unit['active'] else 'inactive'}"
                        f"\nLoadState={'loaded' if (test.units / name).exists() else 'not-found'}"
                        f"\nUnitFileState={unit['enabled']}\nMainPID={unit['pid']}"
                        for name in names[2:] for unit in [test.live[name]])
                return super().ctl(action, *names, **options)

            def run(self, *args, **options):
                if "const slots = new UpdaterSlots" in args[-1]:
                    program = args[-1].replace("/opt/latex-renderer", str(test.root)).replace(", 0);", ");")
                    return subprocess.check_output([node, *args[1:-1], program], timeout=10)
                try:
                    return super().run(*args, **options)
                except subprocess.CalledProcessError as error:
                    if error.returncode == -signal.SIGKILL:
                        test.hit("physical")
                    raise

            def query(self, slot, pid, *args, **options):
                test.assertEqual(slot, selected["current"])
                return super().query(slot, pid, *args, **options)

        module = self.root / "fixture/host-mutation-boot.mjs"
        module.write_text(module.read_text().replace(
            "await rename(temporary, path);",
            'await rename(temporary, path); if (path === process.env.INTERRUPT_FILE) process.kill(process.pid, "SIGKILL");'))
        override = self.units / (pf.MANAGER + ".d/zz-host-policy.conf")
        for point in (*pf.PHASES, "fence", "partial-stop", "physical", "publish", "state", "readiness",
                      "start-" + pf.MANAGER, "start-" + self.timer):
            with self.subTest(point=point):
                self.reset()
                shutil.rmtree(self.units)
                shutil.copytree(installed, self.units)
                for directory in (self.policy, pf.LIB):
                    shutil.rmtree(directory, ignore_errors=True)
                    directory.mkdir()
                for name in ("mutation-lock.mjs", "host-mutation-boot.mjs"):
                    shutil.copy(scripts / name, self.policy / name)
                self.write(self.policy / "host-mutation-boot.sh", launcher)
                shutil.copy(scripts / "mutation-lock.mjs", self.root / "updater/bootstrap-v1")
                for name in ("ready", "layout-ready"):
                    self.write(self.policy / name, "1\n")
                self.write(pf.LIB / "latex-renderer-update-helper", helper, 0o755)
                for name in ("activation", "transport"):
                    shutil.copy(scripts / f"updater-{name}.mjs", pf.LIB / f"latex-renderer-updater-{name}.mjs")
                self.write(pf.HELPER, mode=0o660)
                self.live[pf.LISTENER]["active"] = True
                expected = Published().units()
                with runtime.GenerationPins() as pins:
                    with self.assertRaisesRegex(ValueError, "update-preflight"):
                        runtime.check_bootstrap_host(pins)
                self.interrupt(Published, point, override)
                if point == "physical":
                    self.assertTrue(override.is_file())
                    override.write_text("incomplete")
                with patch.object(Published, "host_tools_current", return_value=True):
                    Published().execute()
                record = json.loads(pf.RECORD.read_text())
                self.assertEqual(record["phase"], "complete")
                self.assertEqual(record["slot"], selected)
                self.assertEqual(record["units"], expected)
                self.assertEqual(Published().units(), expected)
                self.assertEqual(record["policy"]["mode"], "automatic")
                self.assertEqual(self.mode, "notify")
                self.assertEqual(pf.HELPER.stat().st_mode & 0o777, 0o600)
                self.assertFalse(list(self.units.glob("*/90-update-preflight.conf")))
                for name, data in current.items():
                    self.assertEqual((self.units / name).read_text(), data.replace("@TOOLS@", str(self.root / "local")))
                with runtime.GenerationPins() as pins:
                    runtime.check_bootstrap_host(pins)

        # Repeat admission after a refused update with a completed preflight.
        repeated = [pf.PREFIX + name + ".service" for name in (
            "backup", "image-refresh", "update-refresh", "image-operation-watchdog")]
        for name in repeated:
            self.live[name].update(failed=True, pid=0)
        host = Published()
        with runtime.ExitStack() as stack:
            host.admission(stack)
        for name in repeated:
            self.assertTrue(host.pending["units"][name]["failed"])
            self.assertFalse(host.pending["units"][name]["active"])
        for name, pid in ((pf.PREFIX + "backup-verify.service", 0), *((name, 42) for name in repeated)):
            self.live[name].update(failed=True, pid=pid)
            with runtime.ExitStack() as stack, self.assertRaisesRegex(pf.Busy, name):
                Published().admission(stack)
            self.live[name]["failed"] = False


class Preflight(PreflightFixture):
    def activated_host(self, *, operation=False, persistent=False):
        pf = self.pf
        test = self
        lock = self.write("activation.lock")
        activated_pid = self.live[pf.MANAGER]["pid"]
        self.posts = []
        self.stops = []

        class Activated(self.host_class):
            def admission(self, stack):
                self.lock(stack, lock)
                return super().admission(stack)

            def query(self, slot, pid, ready=False, *, notify=False):
                test.assertEqual(slot, "verified")
                test.assertEqual(pid, test.live[pf.MANAGER]["pid"])
                if notify:
                    test.posts.append(pid)
                    if operation or persistent or pid == activated_pid:
                        with lock.open() as fd, test.assertRaises(BlockingIOError):
                            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                        code = "UPDATE_OPERATION_ACTIVE" if operation else "UPDATE_ACTIVATION_PENDING"
                        response = io.BytesIO(pf.encode({"error": {"code": code}}))
                        response.status = 409
                        pf.check_response(response, notify)
                return super().query(slot, pid, ready, notify=notify)

            def ctl(self, action, *names, **options):
                if action == "stop" and pf.MANAGER in names:
                    test.stops.append(test.live[pf.MANAGER]["pid"])
                    for name in (*pf.WORK, *pf.TRANSPORT):
                        test.assertEqual((test.units / (name + ".d/90-update-preflight.conf")).read_bytes(), pf.FENCE)
                if action == "start":
                    for name in names:
                        if name in pf.TRANSPORT and (test.units / (name + ".d/90-update-preflight.conf")).exists():
                            test.live[name].update(active=False, pid=0)
                            return
                    if pf.MANAGER in names:
                        test.live[pf.MANAGER]["pid"] += 1
                super().ctl(action, *names, **options)
                if action == "stop" and names == pf.TRANSPORT:
                    test.hit("transport-stop")

        return Activated

    def test_committed_activation_restarts_idle_controller_once_before_policy(self):
        host = self.activated_host()
        host().execute()
        self.assertEqual(self.posts, [42, 43])
        self.assertEqual(self.mode, "notify")
        self.assertEqual(json.loads(self.pf.RECORD.read_text())["phase"], "complete")

    def test_policy_conflict_with_operation_preserves_controller(self):
        host = self.activated_host(operation=True)
        expected = host().units()
        with self.assertRaisesRegex(self.pf.Busy, "HTTP 409"):
            host().execute()
        self.assertEqual(self.live, expected)
        self.assertEqual(self.stops, [])
        self.assertEqual(self.posts, [42])
        self.assertEqual(self.mode, "automatic")

    def test_activation_refusal_rechecks_operation_journal_before_stop(self):
        pf = self.pf
        host = self.activated_host()()
        op = "updop_123_abc"
        state = self.write("manager/state.json", json.dumps(dict(
            version=1, policy=dict(mode="automatic", channel="stable"), lastOperationId=op)))
        journal = self.write("manager/operations/" + op + ".json", json.dumps(dict(
            id=op, status="succeeded", finishedAt="2026-12-12T10:00:00Z")))
        program = pf.STATE_PROGRAM.replace("/var/lib/latex-renderer/update-manager", str(state.parent))
        query = host.query

        def policy(*args, **options):
            if options.get("notify"):
                journal.write_text(json.dumps(dict(id=op, status="running")))
            return query(*args, **options)

        def run(*args, **options):
            return subprocess.run(args, input=options["input"], check=True, capture_output=True, text=True).stdout

        host.query = policy
        host.user = pf.pwd.getpwuid(os.getuid())
        host.gid = os.getgid()
        host.state = pf.Preflight.state.__get__(host)
        host.run = run
        with patch.object(pf, "STATE_PROGRAM", program), self.assertRaisesRegex(pf.Busy, "unfinished operation"):
            host.execute()
        self.assertEqual(self.posts, [42])
        self.assertEqual(self.stops, [])
        self.assertTrue(self.live[pf.MANAGER]["active"])
        self.assertFalse(list(self.units.glob("*/90-update-preflight.conf")))

    def test_repeated_activation_refusal_pauses_preflight(self):
        host = self.activated_host(persistent=True)
        with self.assertRaisesRegex(self.pf.Busy, "HTTP 409"):
            host().execute()
        self.assertEqual(self.posts, [42, 43])
        self.assertEqual(self.mode, "automatic")
        self.assertTrue((self.policy / "intent.json").exists())
        self.assertFalse(self.live[self.pf.MANAGER]["active"])

    def test_restart_intent_sync_precedes_fencing_on_retry(self):
        pf = self.pf
        host = self.activated_host()
        intent = self.policy / "intent.json"
        reconcile = pf.reconcile

        def interrupt(path, checksum=None, mode=None):
            if path == intent and json.loads(path.read_bytes()).get("restartController"):
                self.assertEqual((checksum, mode), (pf.digest(path.read_bytes()), 0o600))
                raise OSError(errno.EIO, "sync")
            reconcile(path, checksum, mode)

        with patch.object(pf, "reconcile", interrupt):
            for _ in range(2):
                with self.assertRaisesRegex(OSError, "sync"):
                    host().execute()
                self.assertFalse(list(self.units.glob("*/90-update-preflight.conf")))
        self.assertEqual(self.posts, [42])
        self.assertEqual(self.stops, [])

    def test_restart_timeout_during_durable_confirmation(self):
        self.check_restart_timeout("confirm")

    def test_restart_timeout_during_live_confirmation(self):
        self.check_restart_timeout("read")

    def check_restart_timeout(self, action):
        pf = self.pf
        self.live[pf.LISTENER]["active"] = True
        host = self.activated_host()()
        state = host.state

        def timeout(request="read"):
            if self.mode == "notify" and request == action:
                raise TimeoutError()
            return state(request)

        with patch.object(host, "state", timeout), self.assertRaises(TimeoutError):
            host.execute()
        self.assertEqual(self.posts, [42, 43])
        self.assertEqual(self.stops, [42, 43])
        self.assertFalse(pf.RECORD.exists())
        for name in pf.TRANSPORT:
            self.assertFalse(self.live[name]["active"])
            self.assertEqual((self.units / (name + ".d/90-update-preflight.conf")).read_bytes(), pf.FENCE)

    def test_interrupted_transport_stop_resumes_with_active_refresh_timer(self):
        self.check_interrupted_restart("transport-stop")

    def test_interrupted_controller_restart_retains_original_transport_and_policy(self):
        self.check_interrupted_restart("start-" + self.pf.MANAGER)

    def check_interrupted_restart(self, point):
        pf = self.pf
        self.live[pf.LISTENER]["active"] = True
        host = self.activated_host()
        original = host().units()
        self.interrupt(host, point)
        self.assertEqual(self.mode, "automatic")
        self.assertTrue((self.units / (pf.WORK[0] + ".d/90-update-preflight.conf")).exists())
        if point == "transport-stop":
            self.assertTrue(self.live[self.timer]["active"])
            for name in pf.TRANSPORT:
                self.assertFalse(self.live[name]["active"])
                self.assertEqual((self.units / (name + ".d/90-update-preflight.conf")).read_bytes(), pf.FENCE)
        else:
            self.live[self.timer]["active"] = False
        host().execute()
        self.assertEqual(len(self.posts), 1)
        record = json.loads(pf.RECORD.read_text())
        self.assertEqual(record["phase"], "complete")
        self.assertEqual(record["units"], original)
        self.assertEqual(record["policy"]["mode"], "automatic")
        self.assertEqual(self.mode, "notify")
        self.assertTrue(self.live[pf.LISTENER]["active"])
        self.assertTrue(self.live[self.timer]["active"])
        self.assertFalse(list(self.units.glob("*/90-update-preflight.conf")))

    def test_crash_retry_restores_snapshot_at_every_boundary(self):
        pf = self.pf
        for point in (*pf.PHASES, "fence", "partial-stop", "publish", "state", "readiness",
                      "start-" + pf.MANAGER, "start-" + self.timer):
            with self.subTest(point=point):
                self.reset()
                expected = self.host_class().units()
                override = self.units / "test.service.d/policy.conf"
                override.unlink(missing_ok=True)
                self.interrupt(self.host_class, point)
                receipt = (pf.POLICY.parent / "preflight-policy.json").read_bytes()
                if point in ("publish", "installed"):
                    override.write_text("incomplete")
                with patch.object(self.host_class, "host_tools_current", return_value=True):
                    self.host_class().execute()
                record = json.loads(pf.RECORD.read_text())
                self.assertEqual(record["phase"], "complete")
                self.assertEqual(record["policy"]["mode"], "automatic")
                self.assertEqual(record["units"], expected)
                self.assertEqual(self.live, expected)
                self.assertEqual(self.mode, "notify")
                self.assertFalse(list(self.units.glob("*/90-update-preflight.conf")))
                self.assertEqual(override.read_text(), str(self.root / "local"))
                self.assertEqual(receipt, pf.encode(record["policySwitch"]))
                self.assertEqual(receipt, (pf.POLICY.parent / "preflight-policy.json").read_bytes())

    def test_waits_briefly_for_queued_jobs_with_released_locks(self):
        pf = self.pf
        lock = self.write("queued.lock")
        for jobs, message in ((2, None), (99, "queued host jobs")):
            with self.subTest(jobs=jobs):
                self.reset()
                expected = self.host_class().units()
                clock = SimpleNamespace(now=0.0)
                remaining = jobs

                def sleep(seconds):
                    nonlocal remaining
                    clock.now += seconds
                    # A queued job can only finish while the host lock is free.
                    with lock.open() as fd:
                        try:
                            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                        except BlockingIOError:
                            return
                    remaining -= 1

                class Queued(self.host_class):
                    def admission(self, stack):
                        self.lock(stack, lock)
                        pf.Preflight.idle(self)
                        return super().admission(stack)

                    def ctl(self, action, *names, **options):
                        if action in ("list-jobs", "list-units", "show"):
                            return "48 job start waiting" if action == "list-jobs" and remaining > 0 else ""
                        return super().ctl(action, *names, **options)

                fake = SimpleNamespace(monotonic=lambda: clock.now, sleep=sleep)
                with patch.object(pf, "time", fake):
                    if message is None:
                        Queued().execute()
                        self.assertEqual(json.loads(pf.RECORD.read_text())["phase"], "complete")
                        continue
                    with self.assertRaisesRegex(pf.Busy, message):
                        Queued().execute()
                self.assertLess(clock.now, 60)
                self.assertFalse(pf.RECORD.exists())
                self.assertEqual(self.live, expected)
                self.assertEqual(self.mode, "automatic")

    def test_waits_for_the_new_controller_to_adopt_the_listener(self):
        pf = self.pf
        clock = SimpleNamespace(now=0.0)

        def sleep(seconds):
            clock.now += seconds

        fake = SimpleNamespace(monotonic=lambda: clock.now, sleep=sleep)
        for adopted, succeeds in ((1, True), (99, False)):
            with self.subTest(adopted=adopted), patch.object(pf, "time", fake):
                clock.now = 0.0
                host = self.host_class()
                host.record = {"slot": {"current": "verified"}}
                host.user = SimpleNamespace(pw_uid=1)
                self.live[pf.LISTENER]["active"] = True
                host.read = lambda path: b"x" * 32
                sent = []

                class Connection:
                    def __enter__(self):
                        return self

                    def __exit__(self, *_):
                        pass

                    def settimeout(self, _):
                        pass

                    setsockopt = connect = lambda self, *_: None

                    def getsockopt(self, *_):
                        return struct.pack("3i", 42 if clock.now >= adopted else 41, 1, 1)

                    def sendall(self, data):
                        sent.append(clock.now)
                        raise pf.Busy("reached the controller")

                host.query = lambda slot, pid, ready, notify: pf.Preflight.controller(host, slot, pid, ready, notify)
                with patch.object(pf.socket, "socket", lambda *_: Connection()):
                    with self.assertRaisesRegex(pf.Busy, "reached the controller" if succeeds else "supervised listener"):
                        host.wait_controller()
                self.assertEqual(sent, [1.0] if succeeds else [])

    def test_busy_hosts_preserve_live_configuration(self):
        for problem in ("pending", "activation", "refresh"):
            self.reset()
            self.problem = problem
            if problem == "refresh":
                self.live[self.pf.WORK[0]]["active"] = True
            expected = self.host_class().units()
            with self.assertRaises(self.pf.Busy):
                self.host_class().execute()
            self.assertFalse(self.pf.RECORD.exists())
            self.assertEqual(self.live, expected)
            self.assertFalse(list(self.units.iterdir()))
            self.assertEqual(self.mode, "automatic")
        path = self.write("lock")
        with path.open() as held, runtime.ExitStack() as stack:
            fcntl.flock(held, fcntl.LOCK_EX)
            with self.assertRaises(self.pf.Busy):
                self.host_class().lock(stack, path)

    def test_policy_receipt_precedes_first_switch_and_is_not_inferred(self):
        pf = self.pf
        receipt = pf.POLICY.parent / "preflight-policy.json"
        host = self.host_class()
        with patch.object(host, "close_admission", side_effect=SystemExit), self.assertRaises(SystemExit):
            host.execute()
        self.assertEqual(self.mode, "automatic")
        value = json.loads(receipt.read_bytes())
        self.assertEqual(value["mode"], "automatic")
        self.assertRegex(value["id"], "^[a-f0-9]{32}$")
        self.assertRegex(value["at"], "Z$")
        self.assertEqual(receipt.stat().st_mode & 0o777, 0o644)
        self.host_class().execute()
        self.assertEqual(json.loads(receipt.read_bytes()), value)
        self.reset()
        self.mode = "notify"
        self.host_class().execute()
        self.assertFalse(receipt.exists())
        self.assertIn("Automatic updates resume", pf.completion_message({}, True))
        self.assertNotIn("resume", pf.completion_message({}, False))
        self.assertNotIn("notify", pf.completion_message({}, None))
        with patch.dict(os.environ, PREFLIGHT_LOCALE="ja_JP.UTF-8", PREFLIGHT_LANGUAGES=""):
            package = {"messages": {"ja": {"preflightAutomatic": "自動適用"}}}
            self.assertEqual(pf.completion_message(package, None), "自動適用")

    def test_new_package_republishes_completed_guard(self):
        pf = self.pf
        self.host_class().execute()
        receipt = (pf.POLICY.parent / "preflight-policy.json").read_bytes()
        host = self.host_class()
        host.package["version"] = MANAGED
        guard = pf.LIB / "privileged-runtime.py"
        updated = guard.read_bytes() + b"\n# updated guard\n"
        read = host.read
        with patch.object(host, "host_tools_current", return_value=True), \
                patch.object(host, "read", side_effect=lambda path: updated if path == pf.SOURCE / guard.name else read(path)):
            host.execute()
        self.assertEqual(guard.read_bytes(), updated)
        self.assertEqual(receipt, (pf.POLICY.parent / "preflight-policy.json").read_bytes())
        self.assertEqual(json.loads(pf.RECORD.read_text())["package"], MANAGED)

    def managed_refresh(self):
        pf = self.pf
        self.host_class().execute()
        self.receipt = pf.POLICY.parent / "preflight-policy.json"
        self.original_receipt = self.receipt.read_bytes()
        self.receipt_inode = self.receipt.stat().st_ino
        program = pf.STATE_PROGRAM.replace("/var/lib/latex-renderer/update-manager", str(self.root / "manager"))
        self.write("releases/managed/.latex-renderer-release.json", json.dumps({"version": CANDIDATE}))
        (self.root / "current").unlink()
        (self.root / "current").symlink_to("releases/managed")
        test = self

        class Refresh(self.host_class):
            def host_tools_current(self):
                return False

            def state(self, action="read", observed=None):
                test.assertNotIn(action, ("notify", "confirm"))
                if action == "pending":
                    test.write("manager/state.json", json.dumps({
                        "version": 1, "policy": super().state(), "policyPreflightId": json.loads(test.original_receipt)["id"],
                    }))
                    return json.loads(subprocess.check_output(
                        ["/usr/bin/python3", "-I", "-B", "-S", "-c", program, action], input=pf.encode(observed)))
                return super().state(action, observed)

            def publish(self):
                for name in (pf.WORK[0], pf.MANAGER, pf.LISTENER, test.timer):
                    test.assertFalse(test.live[name]["active"])
                    test.assertTrue((test.units / (name + ".d/90-update-preflight.conf")).exists())
                super().publish()

        return Refresh

    def check_managed_refresh(self, host, mode):
        pf = self.pf
        host.execute()
        self.assertEqual(self.mode, mode)
        self.assertEqual(host.record["phase"], "complete")
        self.assertNotIn("policySwitch", host.record)
        self.assertEqual(self.receipt.stat().st_ino, self.receipt_inode)
        self.assertEqual(self.receipt.read_bytes(), self.original_receipt)
        self.assertFalse((pf.POLICY / "intent.json").exists())
        self.assertFalse((pf.POLICY / "completing").exists())
        self.assertFalse(list(self.units.glob("*/90-update-preflight.conf")))
        message = pf.completion_message(host.package, host.pending_restore())
        self.assertIn("Automatic updates are enabled" if mode == "automatic" else "notify only", message)
        self.assertNotIn("resume", message)

    def test_managed_tool_and_package_refresh_preserve_owner_policy(self):
        refresh = self.managed_refresh()
        self.write("releases/managed/.latex-renderer-release.json", json.dumps({"version": MANAGED}))
        for mode in ("automatic", "notify"):
            with self.subTest(mode=mode):
                self.mode = mode
                host = refresh()
                if mode == "notify":
                    host.package["version"] = MANAGED
                self.check_managed_refresh(host, mode)

    def test_managed_refresh_retries_after_each_interruption(self):
        pf = self.pf
        refresh = self.managed_refresh()
        expected = refresh().units()
        self.mode = "automatic"
        for point in ("intent", *pf.PHASES, "fence", "partial-stop", "publish", "readiness", "start-" + self.timer):
            with self.subTest(point=point):
                self.interrupt(refresh, point)
                self.assertEqual(self.mode, "automatic")
                self.assertTrue((pf.POLICY / "completing").exists()
                                or json.loads(pf.RECORD.read_text())["phase"] != "complete")
                for unit in self.live.values():
                    unit["active"] = False
                self.check_managed_refresh(refresh(), "automatic")
                self.assertEqual(self.live, expected)

    def test_managed_refresh_keeps_owner_change_on_newer_package_retry(self):
        refresh = self.managed_refresh()
        self.mode = "automatic"
        self.interrupt(refresh, "start-" + self.timer)
        self.mode = "notify"
        newer = refresh()
        newer.package["version"] = MANAGED
        self.check_managed_refresh(newer, "notify")
        self.assertEqual(newer.record["package"], MANAGED)
        self.interrupt(lambda: newer, "complete")
        self.mode = "automatic"
        retry = refresh()
        retry.package["version"] = MANAGED
        self.check_managed_refresh(retry, "automatic")

    def test_output_is_fenced_and_drained_before_publication(self):
        pf = self.pf
        self.live[pf.OUTPUT]["active"] = True
        host = self.host_class()
        publish = host.publish

        def checked_publish():
            self.assertTrue((self.units / (pf.OUTPUT + ".d/90-update-preflight.conf")).exists())
            self.assertFalse(self.live[pf.OUTPUT]["active"])
            publish()

        with patch.object(host, "publish", checked_publish):
            host.execute()
        self.assertTrue(self.live[pf.OUTPUT]["active"])

    def test_retry_reuses_verified_publication(self):
        self.crash = "installed"
        Path(runtime.GH).chmod(0o755)
        with self.assertRaises(SystemExit):
            self.host_class().execute()
        with patch.object(self.host_class, "host_tools_current", return_value=True), \
                patch.object(self.host_class, "publish", side_effect=AssertionError("Already installed")):
            self.host_class().execute()
        self.assertEqual(json.loads(self.pf.RECORD.read_text())["phase"], "complete")

    def test_activation_change_during_readiness_pauses_before_timer_restore(self):
        pf = self.pf
        expected = self.host_class().units()
        host = self.host_class()
        query = host.query

        def changed(slot, pid, ready=False, **options):
            if ready:
                self.problem = "activation"
            return query(slot, pid, ready, **options)

        host.query = changed
        with self.assertRaises(pf.Busy):
            host.execute()
        self.assertFalse(any(unit["active"] for unit in self.live.values()))
        self.assertEqual(len(list(self.units.glob("*/90-update-preflight.conf"))), len(pf.FENCED))
        self.problem = None
        self.host_class().execute()
        self.assertEqual(self.live, expected)


class PreflightJournal(PreflightFixture):
    def test_sync_failure_replays_original_snapshot_including_complete(self):
        pf = self.pf
        original = pf.reconcile
        for phase in (*pf.PHASES, "fence", "remove"):
            with self.subTest(phase=phase):
                self.reset()
                for name in (pf.IMAGE, *pf.DEPENDENTS, *pf.SOCKETS):
                    self.live[name]["active"] = True
                expected = self.host_class().units()
                failed = False

                def interrupt(path, checksum=None, mode=None):
                    nonlocal failed
                    boundary = None
                    if path == pf.RECORD:
                        boundary = json.loads(path.read_text())["phase"]
                    elif path.name == "90-update-preflight.conf":
                        boundary = "fence" if checksum else "remove"
                    if not failed and boundary == phase:
                        self.assertEqual(self.mode, "notify")
                        failed = True
                        raise OSError(errno.EIO, "sync")
                    original(path, checksum, mode)

                with patch.object(pf, "reconcile", interrupt), self.assertRaises(OSError):
                    self.host_class().execute()
                self.assertTrue(failed)
                if phase == "complete":
                    self.assertEqual(json.loads(pf.RECORD.read_text())["phase"], "complete")
                    self.assertFalse(any(unit["active"] for unit in self.live.values()))
                with patch.object(self.host_class, "host_tools_current", return_value=True):
                    self.host_class().execute()
                self.assertEqual(self.live, expected)
                self.assertEqual(json.loads(pf.RECORD.read_text())["units"], expected)
                self.assertFalse(list(self.units.glob("*/90-update-preflight.conf")))
                self.assertFalse((pf.POLICY / "completing").exists())

    def test_each_fence_entry_reconciles_after_interrupted_parent_sync(self):
        pf = self.pf
        host = self.host_class()
        host.record = {"units": host.units()}
        reconcile = pf.reconcile
        for install in (True, False):
            pending = {self.units / (name + ".d/90-update-preflight.conf") for name in pf.FENCED}
            def interrupt(path, checksum=None, mode=None):
                if path in pending:
                    self.assertEqual(path.exists(), install)
                    pending.remove(path)
                    raise OSError(errno.EIO, "sync")
                reconcile(path, checksum, mode)

            with patch.object(pf, "reconcile", interrupt):
                for _ in pf.FENCED:
                    with self.assertRaises(OSError):
                        host.fence(pf.FENCED, install)
                self.assertFalse(pending)
            with patch.object(pf, "reconcile", wraps=reconcile) as replay:
                host.fence(pf.FENCED, install)
                self.assertEqual(replay.call_count, len(pf.FENCED))

    def test_policy_publication_waits_for_the_installer_provisioning_lock(self):
        pf = self.pf
        host = self.host_class()
        host.execute()
        manifest = json.loads((pf.POLICY.parent / "host-policy-verified.json").read_text())
        files = {Path(name): b"new policy" for name in manifest}
        pending = pf.POLICY.parent / "host-policy-pending.json"
        lock = pf.POLICY / "provision.lock"
        # Signal from the fixture copy only after the real lock attempt failed.
        module = self.root / "fixture/host-mutation-boot.mjs"
        reader, writer = socket.socketpair()
        with reader, writer, patch.object(host, "run", functools.partial(host.run, pass_fds=(writer.fileno(),))):
            reader.settimeout(30)
            source = module.read_text()
            marker = "await delay(100);"
            self.assertIn(marker, source)
            module.write_text(source.replace(marker,
                f"if (!attempts) (await import('node:fs')).writeSync({writer.fileno()}, 'B'); {marker}", 1))
            worker = threading.Thread(target=host.policy_batch, args=("publish", files))
            with lock.open("a+b") as installer_lock:
                os.fchmod(installer_lock.fileno(), 0o600)
                fcntl.flock(installer_lock, fcntl.LOCK_EX)
                worker.start()
                try:
                    self.assertEqual(reader.recv(1), b"B")
                    self.assertFalse(pending.exists())
                    self.assertTrue(worker.is_alive())
                finally:
                    fcntl.flock(installer_lock, fcntl.LOCK_UN)
                    worker.join(30)
                    module.write_text(source)
        self.assertFalse(worker.is_alive())
        self.assertTrue(pending.exists())
        self.assertTrue(all(path.read_bytes() == b"new policy" for path in files))
        host.policy_batch("restore")

    def test_journal_restores_the_previous_sealed_verifier(self):
        pf = self.pf
        host = self.host_class()
        gh = Path(runtime.GH)
        original = gh.read_bytes()
        self.assertEqual(host.restorable_verifier(), (str(gh),))
        host.policy_batch("begin", capture=host.restorable_verifier())
        gh.write_bytes(b"replacement")
        host.policy_batch("restore")
        self.assertEqual(gh.read_bytes(), original)
        # An unchecked link is not restored; the verified replacement stays.
        link = gh.with_name("gh-link-target")
        link.write_bytes(b"unchecked")
        gh.unlink()
        gh.symlink_to(link)
        self.assertEqual(host.restorable_verifier(), ())
        self.assertFalse((pf.POLICY.parent / "host-policy-pending.json").exists())

    def test_crash_before_policy_directory_sync_replays_or_restores_every_entry(self):
        pf = self.pf
        host = self.host_class()
        host.execute()
        manifest = json.loads((pf.POLICY.parent / "host-policy-verified.json").read_text())
        files = {Path(name): b"new policy" for name in manifest}
        original = {path: path.read_bytes() for path in files}
        module = self.root / "fixture/host-mutation-boot.mjs"
        module.write_text(module.read_text().replace(
            "await rename(temporary, path);",
            "await rename(temporary, path); if (path === process.env.FAIL_PATH) process.kill(process.pid, 'SIGKILL');"))
        for path in [*files, pf.POLICY.parent / "host-policy-pending.json", pf.POLICY.parent / "host-policy-verified.json"]:
            with self.subTest(path=path):
                with patch.dict(os.environ, FAIL_PATH=str(path)), self.assertRaises(subprocess.CalledProcessError) as caught:
                    host.policy_batch("publish", files)
                    host.policy_batch("commit")
                self.assertEqual(caught.exception.returncode, -signal.SIGKILL)
                # A second process must sync matching entries too. Restore
                # must use the prior image even if the new manifest is visible.
                host.policy_batch("publish", files)
                self.assertTrue(all(path.read_bytes() == data for path, data in files.items()))
                host.policy_batch("restore")
                self.assertTrue(all(path.read_bytes() == data for path, data in original.items()))
                self.assertEqual(json.loads((pf.POLICY.parent / "host-policy-verified.json").read_text()), manifest)


class PreflightRestore(PreflightFixture):
    def test_changed_activation_between_listener_and_service(self):
        pf = self.pf
        self.live[pf.LISTENER]["active"] = True
        host = self.host_class()
        ctl = host.ctl
        started = []

        def change(action, *names, **options):
            ctl(action, *names, **options)
            if action == "start":
                started.extend(names)
                self.problem = "activation"

        host.ctl = change
        with self.assertRaises(pf.Busy):
            host.execute()
        self.assertEqual(started, [pf.LISTENER])
        self.assertFalse(any(unit["active"] for unit in self.live.values()))

    def test_socket_query_and_timer_catch_up_preserve_services(self):
        pf = self.pf
        for trigger, services in (
            (pf.LISTENER, (pf.MANAGER,)),
            (pf.PREFIX + "image-refresh.timer", (pf.PREFIX + "image-refresh.service", pf.IMAGE)),
            (self.timer, (pf.WORK[0], pf.IMAGE, pf.MANAGER)),
            (pf.PREFIX + "image-operation-watchdog.timer", (pf.PREFIX + "image-operation-watchdog.service", pf.IMAGE)),
        ):
            with self.subTest(trigger=trigger):
                self.reset()
                self.live[self.timer]["active"] = self.live[pf.MANAGER]["active"] = False
                self.live[trigger]["active"] = True
                self.live[pf.SOCKETS[1]]["active"] = True
                self.live[pf.PREFIX + "worker.service"]["active"] = True
                host = self.host_class()
                ctl = host.ctl
                woke = False

                def wake(action, *names, **options):
                    nonlocal woke
                    if woke:
                        self.assertNotEqual(action, "stop")
                    ctl(action, *names, **options)
                    if action != "start":
                        return
                    if trigger == pf.LISTENER and pf.SOCKETS[1] in names:
                        # The readiness process went idle. A status query on the
                        # restored listener now starts another controller.
                        self.live[pf.MANAGER]["active"] = False
                        self.assertTrue(self.live[pf.LISTENER]["active"])
                        self.live[pf.MANAGER].update(active=True, pid=43)
                        host.query("verified", 43)
                    elif trigger != pf.LISTENER and trigger in names:
                        for service in services:
                            self.live[service]["active"] = True
                    else:
                        return
                    woke = True
                    self.live[pf.DEPENDENTS[0]]["active"] = True

                host.ctl = wake
                host.execute()
                self.assertTrue(woke)
                self.assertEqual(host.record["phase"], "complete")
                self.assertTrue(all(self.live[name]["active"] for name in (trigger, *services)))

    def test_transient_units_settle_during_restoration(self):
        pf = self.pf
        host = self.host_class()
        ctl = host.ctl
        transitions = iter(["activating", "deactivating", "active"])

        def show(action, *args, **options):
            result = ctl(action, *args, **options)
            if action == "start" and self.timer in args:
                host.units = pf.Preflight.units.__get__(host)
            if action == "show":
                return "\n\n".join(f"Id={name}\nLoadState=loaded\nUnitFileState={unit['enabled']}\nActiveState=" +
                                    (next(transitions) if name == pf.MANAGER else 'active' if unit['active'] else 'inactive')
                                    for name in args[2:] for unit in [self.live[name]])
            return result

        host.ctl = show
        host.execute()
        self.assertEqual(list(transitions), [])
        self.assertEqual(host.record["phase"], "complete")
        self.assertTrue(self.live[pf.MANAGER]["active"])

    def test_timer_mismatch_keeps_verified_services_running(self):
        pf = self.pf
        host = self.host_class()
        ctl = host.ctl

        def mismatch(action, *names, **options):
            ctl(action, *names, **options)
            if action == "start" and self.timer in names:
                self.live[self.timer]["active"] = False

        host.ctl = mismatch
        with self.assertRaises(pf.RestoreMismatch):
            host.execute()
        self.assertEqual(host.record["phase"], "notify")
        self.assertTrue(self.live[pf.MANAGER]["active"])
        self.assertTrue((self.units / "test.service.d/policy.conf").exists())

    def test_backup_upload_requires_accessible_executable_before_preflight(self):
        pf = self.pf
        host = self.host_class()
        for setting in ('"/usr/local/bin/aws"', '/usr/local/other/../bin/aws'):
            self.write(pf.BACKUP_ENV, f"BACKUP_UPLOAD_EXECUTABLE={setting}\n")
            with self.assertRaisesRegex(pf.Busy, "BACKUP_UPLOAD_EXECUTABLE"):
                host.execute()
            self.assertFalse(pf.RECORD.exists())
            self.assertEqual(self.mode, "automatic")
        self.write(pf.BACKUP_ENV, "BACKUP_UPLOAD_EXECUTABLE=/usr/bin/aws\n")
        host.check_backup_upload()

    def test_finished_legacy_apply_before_deployment(self):
        pf = self.pf
        op = "updop_123_abc"
        message = (f"Release v{MANAGED} has no latex-renderer-server-{MANAGED}.tar.gz asset; "
                   "refusing a privileged installation")
        entry = dict(id=op, type="apply", status="failed", finishedAt="2026-12-12T10:00:00Z",
                     requestedVersion=MANAGED, expectedUpdater=None, error=message)
        journal = self.write("manager/operations/" + op + ".json", json.dumps(entry))
        state = self.root / "manager/state.json"
        program = pf.STATE_PROGRAM.replace("/var/lib/latex-renderer/update-manager", str(state.parent))

        def read(action="read"):
            return subprocess.run(["/usr/bin/python3", "-I", "-B", "-S", "-c", program, action],
                                  input=json.dumps([op, message]), capture_output=True, text=True)

        for error in (message, None):
            state.write_text(json.dumps(dict(version=1, policy=dict(mode="automatic", channel="stable"),
                                             lastOperationId=op, lastError=error)))
            self.assertEqual(read("compare").returncode, 0 if error else 75)
            self.assertEqual(read("recover").returncode, 0 if error else 75)
            self.assertEqual(read("notify").returncode, 0)
            self.assertEqual(json.loads(state.read_text())["lastOperationId"], op)
            self.assertEqual(json.loads(journal.read_text()), entry)
        # An earlier controller can start an Apply during an interrupted refresh. The helper refuses it.
        paused = ("Privileged Update Manager helper exited with code 75: Update preflight paused. "
                  "Retry sudo /usr/bin/n624-latex server update-preflight.")
        for error in ("Release bundle download failed", paused):
            journal.write_text(json.dumps({**entry, "type": "automatic-apply", "error": error}))
            self.assertEqual(read().returncode, 0)
        verifier = "Rollback to v1.7.4 requires a supported, root-owned /usr/local/bin/gh regular executable."
        rollback = dict(entry, type="rollback", expectedUpdater={"slotId": "candidate"}, error=verifier)
        journal.write_text(json.dumps(rollback))
        self.assertEqual(read().returncode, 0)
        journal.write_text(json.dumps(dict(rollback, error="Rollback failed: " + verifier)))
        self.assertEqual(read().returncode, 75)
        for change in (dict(status="running"), dict(status="unconfirmed"), dict(interrupted=True),
                       dict(finishedAt=None), dict(expectedUpdater={"slotId": "candidate"}),
                       dict(error="RECOVERY_REVIEW_REQUIRED"), dict(error="Deployment requires operator review")):
            journal.write_text(json.dumps({**entry, **change}))
            self.assertEqual(read().returncode, 75, change)

        for kind, message in (
            ("rollback", "No previous known-good application release is available. "
             "Application-only rollback is unavailable. Use the full recovery procedure."),
            ("apply", "Installing an older release requires a schema-compatible rollback or recovery "
             "from a verified pre-upgrade database and storage point"),
        ):
            state.write_text(json.dumps(dict(version=1, policy=dict(mode="automatic", channel="stable"),
                                             lastOperationId=op, lastError=message)))
            journal.write_text(json.dumps({**entry, "type": kind, "error": message}))
            self.assertEqual(read("recover").returncode, 0)
            for action in ("compare", "read", "notify"):
                self.assertEqual(read(action).returncode, 0 if kind == "rollback" else 75, (kind, action))
            journal.write_text(json.dumps({**entry, "type": kind, "error": message,
                                           "expectedUpdater": {"slotId": "candidate"}}))
            for action in ("recover", "compare", "read", "notify"):
                self.assertEqual(read(action).returncode, 75, (kind, action))
        journal.unlink()
        self.assertEqual(read("recover").returncode, 1)
        self.assertEqual(read("compare").returncode, 75)

    def test_timer_timeout_cancels_jobs_and_drains_new_work(self):
        pf = self.pf
        host = self.host_class()
        ctl = host.ctl
        cancelled = []

        def timeout(action, *names, **options):
            if action == "list-jobs":
                return "48 " + pf.WORK[0] + " start running"
            if action == "cancel":
                cancelled.extend(names)
            ctl(action, *names, **options)
            if action == "start" and self.timer in names:
                self.live[pf.WORK[0]]["active"] = True
                raise subprocess.TimeoutExpired("systemctl", 30)

        host.ctl = timeout
        with self.assertRaises(subprocess.TimeoutExpired):
            host.execute()
        self.assertEqual(cancelled, ["48"])
        self.assertFalse(any(unit["active"] for unit in self.live.values()))
        self.assertEqual(len(list(self.units.glob("*/90-update-preflight.conf"))), len(pf.FENCED))

    def test_compatible_package_resumes_original_snapshot(self):
        pf = self.pf
        for point in ("state", "fenced", "installed"):
            with self.subTest(point=point):
                self.reset()
                self.crash = point
                expected = self.host_class().units()
                with self.assertRaises(SystemExit):
                    self.host_class().execute()
                older = self.host_class()
                older.package["version"] = CANDIDATE
                with self.assertRaisesRegex(pf.Busy, "newer compatible"):
                    older.execute()
                newer = self.host_class()
                newer.package["version"] = MANAGED
                newer.package["units"]["test.service.d/policy.conf"] = "new @TOOLS@"
                with patch.object(newer, "host_tools_current", return_value=True):
                    newer.execute()
                record = json.loads(pf.RECORD.read_text())
                self.assertEqual((record["phase"], record["package"]), ("complete", MANAGED))
                self.assertEqual(record["units"], expected)
                self.assertEqual(record["policy"]["mode"], "automatic")
                self.assertTrue((self.units / "test.service.d/policy.conf").read_text().startswith("new "))

    def test_sleeping_controller_uses_policy_endpoint(self):
        pf = self.pf
        self.live[pf.MANAGER]["active"] = self.live[self.timer]["active"] = False
        self.live[pf.LISTENER]["active"] = True
        host = self.host_class()
        host.record = host.snapshot()
        with patch.object(host, "query", wraps=host.query) as query:
            host.close_admission()
        self.assertTrue(self.live[pf.MANAGER]["active"])
        query.assert_any_call("verified", 42, False, notify=True)
        self.assertEqual(self.mode, "notify")

    def test_additional_host_dependents_require_operator_action(self):
        pf = self.pf
        for prop, name in (("BoundBy", "proxy.service"), ("ConsistsOf", "gateway@local.service")):
            host = self.host_class()
            with patch.object(host, "ctl", return_value=(
                    f"Id={pf.IMAGE}\nActiveState=active\nLoadState=loaded\n{prop}={name}")):
                self.live.update(pf.Preflight.units(host, [pf.IMAGE]))
            with self.assertRaisesRegex(pf.Busy, name):
                host.execute()
            self.assertFalse(pf.RECORD.exists())
            self.assertEqual(self.mode, "automatic")

    def test_gc_created_helper_inode_is_normalized_under_exclusion(self):
        path = self.write("staging/update-helper.lock", mode=0o660)
        with path.open() as held, runtime.ExitStack() as stack:
            fcntl.flock(held, fcntl.LOCK_EX)
            with self.assertRaises(runtime.GenerationBusy):
                runtime.lock_helper(stack, str(path), 0)
            self.assertEqual(path.stat().st_mode & 0o777, 0o660)
            fcntl.flock(held, fcntl.LOCK_UN)
            fd = runtime.lock_helper(stack, str(path), 0)
            self.assertTrue(os.path.samestat(os.fstat(fd), os.fstat(held.fileno())))
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            with self.assertRaises(BlockingIOError):
                fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)

    def running_render(self):
        """Activate the user-facing services, with a render that needs ten minutes to finish."""
        pf = self.pf
        worker = pf.PREFIX + "worker.service"
        services = (pf.SOCKETS[1], pf.SOCKETS[3], pf.IMAGE, pf.OUTPUT, pf.DEPENDENTS[0], worker)
        for name in (*services, pf.LISTENER):
            self.live[name]["active"] = True
        host = self.host_class()
        ctl = host.ctl

        def drain(action, *names, timeout=20):
            if action == "stop" and worker in names and self.live[worker]["active"] and timeout < 600:
                raise subprocess.TimeoutExpired("systemctl", timeout)
            return ctl(action, *names)

        host.ctl = drain
        return host, services, worker

    def test_waits_for_a_running_render(self):
        host, services, _ = self.running_render()
        host.execute()
        self.assertEqual(host.record["phase"], "complete")
        self.assertTrue(all(self.live[name]["active"] for name in services))

    def test_unsuccessful_drain_restarts_services_until_retry(self):
        pf = self.pf
        for failure in (subprocess.CalledProcessError(1, "systemctl"), KeyboardInterrupt(), pf.Busy("draining")):
            with self.subTest(failure=repr(failure)):
                self.reset()
                host, services, worker = self.running_render()
                expected = host.units()
                ctl = host.ctl

                def fail(action, *names, **options):
                    if action == "stop" and worker in names:
                        ctl(action, *(name for name in names if name != worker), **options)
                        raise failure
                    return ctl(action, *names, **options)

                host.ctl = fail
                with self.assertRaises((pf.Busy, subprocess.CalledProcessError)):
                    host.execute()
                self.assertTrue(all(self.live[name]["active"] for name in services))
                # Updates and maintenance wait for the retry.
                self.assertFalse(any(self.live[name]["active"] for name in (*pf.TRANSPORT, self.timer)))
                for name in (*pf.TRANSPORT, *pf.WORK, self.timer):
                    self.assertTrue((self.units / (name + ".d/90-update-preflight.conf")).exists())
                self.assertEqual(json.loads(pf.RECORD.read_text())["phase"], "fenced")
                self.host_class().execute()
                self.assertEqual(self.live, expected)
                self.assertFalse(list(self.units.glob("*/90-update-preflight.conf")))

    def test_timeout_keeps_fence_then_restores_socket(self):
        pf = self.pf
        self.live[pf.LISTENER]["active"] = True
        self.live[pf.MANAGER]["active"] = False
        expected = self.host_class().units()
        self.problem = "timeout"
        with self.assertRaises(TimeoutError):
            self.host_class().execute()
        self.assertEqual(len(list(self.units.glob("*/90-update-preflight.conf"))), len(pf.UNITS + pf.RECOVERY))
        self.assertFalse(any(unit["active"] for unit in self.live.values()))
        with self.assertRaises(SystemExit):
            runtime.main(["recovery-allowed"])
        self.problem = None
        self.host_class().execute()
        runtime.main(["recovery-allowed"])
        expected[pf.MANAGER]["active"] = True
        self.assertEqual(self.live, expected)

    def test_keeps_previous_binding_on_failed_tool_refresh(self):
        pf = self.pf
        self.host_class().execute()
        record = json.loads(pf.RECORD.read_text())
        previous = record["tools"]
        self.problem = "timeout"
        replacement = self.write("replacement/gh", "verified")
        with patch.object(self.host_class, "host_tools_current", return_value=False), \
                patch.object(self.host_class, "tools", return_value=str(replacement.parent)):
            with self.assertRaises(TimeoutError):
                self.host_class().execute()
            self.assertEqual((self.units / "test.service.d/policy.conf").read_text(), previous)
            self.assertEqual(json.loads((pf.POLICY / "last-verified.json").read_text()), record)
            self.problem = None
            self.host_class().execute()
        self.assertEqual((self.units / "test.service.d/policy.conf").read_text(), str(replacement.parent))

    def test_published_generation_uses_declared_corepack_and_regular_verifier(self):
        pf = self.pf
        node = self.write("node", "node", 0o755)
        package = self.root / "corepack"
        self.write(package / "package.json", json.dumps({
            "name": "corepack", "version": "0.34.6", "bin": {"corepack": "dist/entry.cjs"},
        }))
        self.write(package / "dist/entry.cjs", "entry")
        selected = runtime.select_corepack(str(package), "0.34.6")
        host = self.host_class()
        host.package["verifier"] = {os.uname().machine: pf.digest(b"verified")}
        # A separately registered Node.js also has an expected digest.
        with patch.object(runtime, "build_tools", return_value=(str(node), selected, {}, pf.digest(b"node"))), \
                patch.object(runtime, "check_setup_node"):
            target = Path(pf.Preflight.tools(host))
            self.assertEqual((target / "node").read_bytes(), b"node")
            self.assertIn("package/dist/entry.cjs", (target / "corepack").read_text())
            self.assertEqual((target / "gh").read_bytes(), b"verified")
            self.assertFalse((target / "gh").is_symlink())
            self.write("local/gh", "different")
            with self.assertRaises(pf.Busy):
                pf.Preflight.tools(host)
            self.assertEqual((target / "gh").read_bytes(), b"verified")

    def test_tool_generation_stays_pinned_and_checks_contents(self):
        files = {"node": "node", "gh": "gh", "corepack": "corepack"}
        identity = self.pf.digest(self.pf.encode({key: self.pf.digest(value.encode()) for key, value in files.items()}))
        root = self.root / "legacy-tools" / identity
        for name, data in files.items():
            self.write(root / name, data, 0o755)
        with runtime.GenerationPins() as pins:
            runtime.check_tool_generation(str(root), pins, mounted=False)
            self.assertIn(str(root), pins.locks)
            self.write("local/gh", "replacement")
            self.assertEqual((root / "gh").read_text(), "gh")
            (root / "gh").write_text("other")
            with self.assertRaises(ValueError):
                runtime.check_tool_generation(str(root), pins, mounted=False)


class Isolation(FilesystemTest):
    def test_exact_package_file_loading_preserves_import_paths(self):
        module_path = self.write("package/privileged-runtime.py", "ORIGIN = __file__\n")
        installer_path = str(module_path.with_name("install-github-cli.py"))
        paths = list(sys.path)
        with patch.object(installer, "__file__", installer_path), patch.object(installer, "os", self.host):
            module = installer.load_runtime()
            self.assertEqual(module.ORIGIN, str(module_path))
            module_path.chmod(0o664)
            with self.assertRaisesRegex(ValueError, "sealed root-owned package"):
                installer.load_runtime()
            module_path.unlink()
            module_path.symlink_to(SCRIPTS / "privileged-runtime.py")
            with self.assertRaisesRegex(ValueError, "sealed root-owned package"):
                installer.load_runtime()
        self.assertEqual(sys.path, paths)
        self.assertFalse((module_path.parent / "__pycache__").exists())
        self.assertTrue(sys.flags.isolated and sys.flags.no_site and sys.flags.dont_write_bytecode)
        self.assertNotIn("site", sys.modules)
        self.assertFalse(any("dist-packages" in path or "site-packages" in path for path in paths))
        self.assertNotIn(str(SCRIPTS), paths)
        self.assertNotIn(str(Path.cwd()), paths)


class Installer(FilesystemTest):
    def setUp(self):
        super().setUp()
        self.destination = self.root / "gh"
        self.previous = self.write("old-gh", "previous verifier")
        self.destination.symlink_to(self.previous.name)
        self.binary = b"#!/bin/sh\nif [ \"$1\" = --version ]; then echo 'gh version 2.98.0'; exit 0; fi\n"
        self.member = "gh_2.98.0_linux_amd64/bin/gh"
        self.archive = self.create_archive()
        self.real_download = installer.download
        self.download = self.enterContext(patch.object(installer, "download", side_effect=self.deliver))
        self.enterContext(patch.object(installer.platform, "machine", return_value="x86_64"))
        self.enterContext(patch.object(installer.os, "geteuid", return_value=0))
        self.chown = self.enterContext(patch.object(installer.os, "fchown"))

    def create_archive(self):
        output = io.BytesIO()
        with tarfile.open(fileobj=output, mode="w:gz") as archive:
            info = tarfile.TarInfo(self.member)
            info.mode = 0o755
            info.size = len(self.binary)
            archive.addfile(info, io.BytesIO(self.binary))
        return output.getvalue()

    def deliver(self, url, asset, stage, environment):
        self.assertTrue(url.endswith("/v2.98.0/gh_2.98.0_linux_amd64.tar.gz"))
        self.assertEqual(self.destination.parent.stat().st_dev, Path(stage).stat().st_dev)
        self.assertEqual(stat.S_IMODE(Path(stage).stat().st_mode), 0o700)
        self.assertEqual(environment, runtime.clean_environment())
        Path(asset).write_bytes(self.archive)

    def install(self, *, digest=None, binary_digest=None):
        if digest is None:
            digest = hashlib.sha256(self.archive).hexdigest()
        if binary_digest is None:
            binary_digest = hashlib.sha256(self.binary).hexdigest()
        with (patch.dict(installer.ASSETS, {"x86_64": ("amd64", digest)}),
              patch.dict(installer.BINARY_SHA256, {"amd64": binary_digest})):
            installer.install(runtime, str(self.destination))

    def assert_previous_and_clean(self):
        self.assertEqual(os.readlink(self.destination), self.previous.name)
        self.assertEqual(self.previous.read_text(), "previous verifier")
        self.assertFalse(list(self.root.glob(".latex-renderer-gh.*")))

    def test_only_reuses_sealed_pinned_binary(self):
        self.destination.unlink()
        marker = self.root / "unverified-ran"
        self.write("gh", f"#!/bin/sh\ntouch '{marker}'\necho 'gh version 3.0.0'\n", 0o755)
        host = HostFixture(str(self.root))
        with patch.object(installer, "os", host), patch.object(host, "geteuid", return_value=0):
            self.install()
            self.assertFalse(marker.exists())
            self.assertEqual(self.destination.read_bytes(), self.binary)
            original = self.destination.stat()
            self.install()
            self.assertTrue(os.path.samestat(self.destination.stat(), original))
            self.download.assert_called_once()
            self.destination.chmod(0o777)
            self.install()
            self.assertEqual(self.download.call_count, 2)

    def test_binary_pin_mismatch_preserves_previous_entry(self):
        with self.assertRaisesRegex(ValueError, "binary failed"):
            self.install(binary_digest="0" * 64)
        self.assert_previous_and_clean()

    def shell_fixture(self):
        script = (SCRIPTS / "install-github-cli.sh").read_text()
        archive = self.root / "fixture.tar.gz"
        archive.write_bytes(self.archive)
        script = script.replace("/usr/local/bin/gh", f"'{self.destination}'")
        script = script.replace(installer.ASSETS["x86_64"][1], hashlib.sha256(self.archive).hexdigest())
        script = script.replace(installer.BINARY_SHA256["amd64"], hashlib.sha256(self.binary).hexdigest())
        return self.write("installer.sh", f"""
id() {{ echo 0; }}
uname() {{ echo x86_64; }}
stat() {{
  if [ "$2" = '%u:%g:%a' ]; then echo 0:0:755; return; fi
  case "$4" in
    "$untrusted") echo 1000:755 ;;
    '{self.root}'|'{self.root}'/*) /usr/bin/stat -c '0:%a' -- "$4" ;;
    *) echo 0:755 ;;
  esac
}}
untrusted=${{1:-}}
mktemp() {{ touch '{self.root}/staged'; /usr/bin/mktemp "$@"; }}
curl() {{
  while [ "$1" != --output ]; do shift; done
  mv '{archive}' "$2"
}}
install() {{ /usr/bin/install -m 0755 "$7" "$8"; }}
""" + script)

    def test_shell_rejects_unsafe_destination_before_staging(self):
        self.destination = self.root / "usr/local/bin/gh"
        self.destination.parent.mkdir(parents=True)
        fixture = self.shell_fixture()

        def reject(*args):
            result = subprocess.run(["/bin/sh", fixture, *args], capture_output=True, text=True, timeout=10)
            self.assertEqual(result.returncode, 78, result.stderr)
            self.assertIn("sealed root-owned", result.stderr)
            self.assertFalse((self.root / "staged").exists())

        for path in (self.destination.parent, self.root / "usr/local", self.root / "usr"):
            with self.subTest(path=path):
                reject(path)
                path.chmod(0o775)
                reject()
                path.chmod(0o755)
                original = path.rename(self.root / "redirect")
                path.symlink_to(original)
                reject()
                path.unlink()
                original.rename(path)

    def test_installers_reclaim_only_private_abandoned_stages(self):
        for shell in (True, False):
            with self.subTest(shell=shell):
                directory = self.root / ("shell" if shell else "python")
                directory.mkdir()
                directory.chmod(0o2755)
                self.destination = directory / "gh"

                def stage(suffix):
                    path = directory / (".latex-renderer-gh." + suffix)
                    path.mkdir(mode=0o700)
                    self.write(path / "state/cache")
                    return path

                abandoned = [stage("abc123"), stage("old_1234")]
                abandoned[0].chmod(0o700)
                abandoned[1].chmod(0o2700)
                retained = stage("kept1234")
                (retained / "previous").symlink_to("missing")
                previous = self.write(stage("backup") / "previous", "verifier")
                unsafe = stage("unsafe")
                unsafe.chmod(0o777)
                unrelated = stage("other.abc123")
                link = directory / ".latex-renderer-gh.link12"
                link.symlink_to(unrelated)
                if shell:
                    fixture = self.shell_fixture()
                    fixture.write_text(fixture.read_text().replace(
                        'curl() {', '''curl() {
  [ "$(/usr/bin/stat -c %a "$temporary_root")" = 700 ] || exit 1'''))
                    subprocess.run(["/bin/sh", fixture], check=True, timeout=10)
                else:
                    with patch.object(installer, "os", self.host):
                        self.install()
                self.assertTrue(all(not entry.exists() for entry in abandoned))
                self.assertEqual(os.readlink(retained / "previous"), "missing")
                self.assertEqual(previous.read_text(), "verifier")
                self.assertTrue(link.is_symlink())
                self.assertTrue((unrelated / "state/cache").exists())
                self.assertTrue(unsafe.is_dir())

    def test_shell_preserves_stage_on_previous_inspection_error(self):
        previous = self.write(".latex-renderer-gh.abc123/previous", "saved verifier")
        previous.parent.chmod(0o700)
        fixture = self.shell_fixture()
        fixture.write_text(fixture.read_text().replace(
            "os.lstat(sys.argv[1])", 'raise OSError(5, "injected lookup failure")'))
        result = subprocess.run(["/bin/sh", fixture], capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("injected lookup failure", result.stderr)
        self.assertEqual(previous.read_text(), "saved verifier")

    def test_shared_private_lock_and_bounded_wait(self):
        fixture = self.shell_fixture()
        fixture.write_text(fixture.read_text().replace("flock -x -w 30", "flock -x -w 0.1"))
        lock = self.root / ".latex-renderer-gh-lock"
        # Hold the Python installer's actual descriptor while running the shell.
        def contend(*_):
            self.assertEqual(stat.S_IMODE(lock.stat().st_mode), 0o700)
            result = subprocess.run(["/bin/sh", fixture], capture_output=True, text=True, timeout=5)
            self.assertEqual(result.returncode, 75, result.stderr)
            self.assertIn("Timed out acquiring", result.stderr)
            self.assertFalse((self.root / "staged").exists())
            with patch.object(installer, "LOCK_TIMEOUT", 0.1):
                with self.assertRaisesRegex(TimeoutError, "Timed out acquiring"):
                    self.install()

            yield lambda: None

        with patch.object(installer, "install_locked", side_effect=contend):
            self.install()
        subprocess.run(["/bin/sh", fixture], check=True, timeout=10)
        lock.chmod(0o755)
        with self.assertRaisesRegex(ValueError, "private root-owned"):
            self.install()
        result = subprocess.run(["/bin/sh", fixture], capture_output=True, text=True, timeout=5)
        self.assertEqual(result.returncode, 78, result.stderr)

    def test_setup_installer_matches_checker_and_replaces_unverified_newer_cli(self):
        script = (SCRIPTS / "install-github-cli.sh").read_text()
        checker = (SCRIPTS / "github-cli.mjs").read_text()
        for cpu, digest in installer.BINARY_SHA256.items():
            self.assertIn(digest, checker)
            self.assertIn("binary_sha256=" + digest, script)
        # Exercise the real shell branch and archive checks without privileges
        # or network. Substitute the destination, fixture pins and OS boundary.
        self.destination.unlink()
        marker = self.root / "unverified-ran"
        self.write("gh", f"#!/bin/sh\ntouch '{marker}'\necho 'gh version 3.0.0'\n", 0o755)
        archive = self.root / "fixture.tar.gz"
        fixture = self.shell_fixture()
        subprocess.run(["/bin/sh", fixture], check=True, timeout=10)
        self.assertFalse(marker.exists())
        self.assertFalse(archive.exists())
        self.assertEqual(self.destination.read_bytes(), self.binary)
        original = self.destination.stat()
        subprocess.run(["/bin/sh", fixture], check=True, timeout=10)
        self.assertTrue(os.path.samestat(self.destination.stat(), original))
        self.assertFalse(list(self.root.glob(".latex-renderer-gh.*")))

    def test_architecture_pins_and_host_requirements(self):
        self.assertEqual(installer.VERSION, "2.98.0")
        self.assertEqual(installer.ASSETS, {
            "x86_64": ("amd64", "3b8ac6b30336802fc1a858d7c084e11cdf24ac1a761ca90b68022d7d729208de"),
            "aarch64": ("arm64", "cf689084f3a3618f7eae4a2420d335d74626d65f5e594b9828d125d69f800d86"),
        })
        with patch.object(installer.platform, "machine", return_value="other"):
            with self.assertRaisesRegex(ValueError, "architecture"):
                self.install()
        with patch.object(installer.os, "geteuid", return_value=1000):
            with self.assertRaisesRegex(ValueError, "requires root"):
                self.install()
        self.root.chmod(0o775)
        with self.assertRaisesRegex(ValueError, "sealed root-owned"):
            self.install()
        self.download.assert_not_called()
        self.assert_previous_and_clean()

    def test_curl_and_probes_have_separate_environments_and_timeouts(self):
        with patch.object(subprocess, "run") as run:
            self.real_download("https://example.com", "archive", str(self.root), runtime.clean_environment())
            command = run.call_args.args[0]
            self.assertEqual(command[:4], ["/usr/bin/curl", "-q", "--proto", "=https"])
            self.assertEqual(run.call_args.kwargs["env"], runtime.clean_environment())
            self.assertEqual(run.call_args.kwargs["timeout"], 120)
        with patch.object(subprocess, "run", wraps=subprocess.run) as run:
            self.install()
        self.assertEqual(len(run.call_args_list), 2)
        for call, args in zip(run.call_args_list, (["--version"], ["attestation", "verify", "--help"])):
            options = call.kwargs
            env = options["env"]
            self.assertEqual(options["timeout"], 5)
            self.assertEqual(call.args[0], [f"/proc/self/fd/{options['pass_fds'][0]}", *args])
            self.assertEqual(env["HOME"], options["cwd"])
            self.assertEqual(env["GH_CONFIG_DIR"], env["HOME"])
            self.assertEqual(env["XDG_STATE_HOME"], env["HOME"])
            self.assertEqual(env["GH_PROMPT_DISABLED"], "1")
            self.assertEqual(env["GH_TELEMETRY"], "disabled")
            self.assertNotIn("NODE_OPTIONS", env)
            self.assertNotIn("TAR_OPTIONS", env)
            self.assertFalse(Path(env["HOME"]).exists())

    def test_publishes_only_after_staged_probe_and_sync(self):
        fsync = os.fsync
        synced = []

        def record(fd):
            synced.append(os.readlink(f"/proc/self/fd/{fd}"))
            if synced[-1].endswith("/gh"):
                self.assertTrue(self.destination.is_symlink())
            if synced[-1] == str(self.root):
                self.assertFalse(self.destination.is_symlink())
            return fsync(fd)

        with patch.object(installer.os, "fsync", side_effect=record):
            self.install()
        self.assertEqual(self.destination.read_bytes(), self.binary)
        self.assertEqual(stat.S_IMODE(self.destination.stat().st_mode), 0o755)
        self.assertEqual(self.chown.call_args.args[1:], (0, 0))
        self.assertEqual(len(synced), 3)
        self.assertEqual(synced[0], synced[1] + "/gh")
        self.assertEqual(synced[2], str(self.root))
        self.assertFalse(list(self.root.glob(".latex-renderer-gh.*")))
        self.assertEqual(self.previous.read_text(), "previous verifier")

    def test_download_and_digest_failures_preserve_previous_entry(self):
        with self.assertRaisesRegex(ValueError, "pinned SHA-256"):
            self.install(digest="0" * 64)
        self.assert_previous_and_clean()
        self.download.side_effect = ValueError("fixture download failure")
        with self.assertRaisesRegex(ValueError, "fixture download failure"):
            self.install()
        self.assert_previous_and_clean()

    def test_version_probe_timeout_and_interrupt_clean_staging(self):
        self.binary = self.binary.replace(b"2.98.0", b"2.97.0")
        self.archive = self.create_archive()
        with self.assertRaisesRegex(ValueError, "pinned version"):
            self.install()
        self.assert_previous_and_clean()
        with patch.object(subprocess, "run", side_effect=subprocess.TimeoutExpired("gh", 5)):
            with self.assertRaisesRegex(ValueError, "cannot verify"):
                self.install()
        self.assert_previous_and_clean()
        self.download.side_effect = SystemExit(143)
        with self.assertRaises(SystemExit):
            self.install()
        self.assert_previous_and_clean()

    def test_failed_capability_probe_preserves_previous_entry(self):
        self.binary += b"exit 1\n"
        self.archive = self.create_archive()
        with self.assertRaisesRegex(ValueError, "cannot verify attestations"):
            self.install()
        self.assert_previous_and_clean()

    def test_failed_file_sync_or_rename_preserves_previous_entry(self):
        for operation in ("fsync", "replace"):
            with patch.object(installer.os, operation, side_effect=OSError("fixture failure")):
                with self.assertRaisesRegex(OSError, "fixture failure"):
                    self.install()
            self.assert_previous_and_clean()

    def test_failed_publication_sync_with_regular_file_or_first_install(self):
        self.destination.unlink()
        for prior in (False, True):
            if prior:
                self.write("gh", "original", mode=0o755)
                previous = self.destination.stat()
            with patch.object(installer.os, "fsync",
                              side_effect=[None, None, OSError("publication failure"), None]) as sync:
                with self.assertRaisesRegex(OSError, "publication failure"):
                    self.install()
            self.assertEqual(sync.call_count, 4)
            if prior:
                self.assertTrue(os.path.samestat(self.destination.stat(), previous))
                self.assertEqual(self.destination.read_text(), "original")
            else:
                self.assertFalse(self.destination.exists())
            self.assertFalse(list(self.root.glob(".latex-renderer-gh.*")))

    def test_preserves_only_previous_entry_when_restoration_is_unavailable(self):
        self.check_retained_stage(interrupt=False)

    def test_preserves_previous_entry_during_interrupted_recovery(self):
        self.check_retained_stage(interrupt=True)

    def check_retained_stage(self, *, interrupt):
        replace = os.replace
        if interrupt:
            handler = signal.signal(signal.SIGTERM, installer.interrupted)
            self.addCleanup(signal.signal, signal.SIGTERM, handler)

        def publish_only(source, destination, **options):
            if source == "previous":
                if interrupt:
                    os.kill(os.getpid(), signal.SIGTERM)
                    self.assertIn(signal.SIGTERM, signal.sigpending())
                raise OSError("fixture restoration failure")
            replace(source, destination, **options)

        with (patch.object(installer.os, "replace", side_effect=publish_only),
              patch.object(installer.os, "fsync", side_effect=[None, None, OSError("publication failure")])):
            if interrupt:
                with self.assertRaises(SystemExit) as stopped:
                    self.install()
                self.assertEqual(stopped.exception.code, 128 + signal.SIGTERM)
            else:
                with self.assertRaisesRegex(installer.UnrestoredEntry, "retained at"):
                    self.install()
        stage, = self.root.glob(".latex-renderer-gh.*")
        self.assertEqual(list(stage.iterdir()), [stage / "previous"])
        self.assertEqual(os.readlink(stage / "previous"), self.previous.name)

    def test_failed_directory_sync_restores_previous_entry(self):
        fsync = os.fsync
        directory = self.root.stat()
        attempts = []

        def fail_first_directory_sync(fd):
            if runtime.identity(os.fstat(fd)) == runtime.identity(directory):
                attempts.append(self.destination.is_symlink())
                if len(attempts) == 1:
                    raise OSError("fixture directory sync failure")
            fsync(fd)

        with patch.object(installer.os, "fsync", side_effect=fail_first_directory_sync):
            with self.assertRaisesRegex(OSError, "fixture directory sync failure"):
                self.install()
        self.assertEqual(attempts, [False, True])
        self.assert_previous_and_clean()


if __name__ == "__main__":
    if sys.argv[1:2] == ["exec-slot"]:
        exec_slot(*sys.argv[2:])
    elif sys.argv[1:2] == ["exec-setup"]:
        root = sys.argv[2]
        runtime.APP = root
        runtime.LOCAL_BIN = root + "/local"
        runtime.os = HostFixture(root)
        probe = runtime.check_setup_node
        def change_alias(fd, pins):
            probe(fd, pins)
            os.unlink(runtime.LOCAL_BIN + "/node")
        runtime.check_setup_node = change_alias
        runtime.main(sys.argv[3:])
    elif sys.argv[1:2] == ["exec-holder"]:
        def only_child(pid):
            return int(Path(f"/proc/{pid}/task/{pid}/children").read_text())
        with runtime.GenerationPins() as pins:
            # Reserve descriptor 3 for the copy delivered by the manager.
            stored = os.open(sys.argv[2], os.O_RDONLY)
            assert stored == 3
            stream = pins.enter_context(open(sys.argv[2]))
            fcntl.flock(stream, fcntl.LOCK_SH)
            pins.locks["fixture"] = stream.fileno()
            if "NOTIFY_SOCKET" in os.environ:
                pins.store()
            os.dup2(stream.fileno(), stored)
            os.environ.update(LISTEN_PID=str(os.getpid()), LISTEN_FDS="1", LISTEN_FDNAMES="generation")
            runtime.retain_controller(pins)
            assert stream.closed
            holder = only_child(os.getpid())
            print(json.dumps([holder, only_child(holder)]), flush=True)
            if "NOTIFY_SOCKET" in os.environ:
                assert os.read(0, 1) == b"x"
                node = os.environ["FIXTURE_NODE"]
                os.execv(node, [node, "-e", "console.log('ready');setInterval(()=>{}, 30000)"])
            signal.pause()
    elif sys.argv[1:2] == ["exec-build-pins"]:
        exec_build_pins(*sys.argv[2:])
    elif sys.argv[1:2] == ["exec-boot"]:
        exec_boot(*sys.argv[2:])
    elif sys.argv[1:2] == ["exec-node"]:
        exec_node(*sys.argv[2:])
    else:
        unittest.main()
