"""Filesystem and process fixtures for the privileged runtime and installer."""
import errno
import fcntl
import hashlib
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
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

SCRIPTS = Path(__file__).resolve().parents[1] / "deploy" / "scripts"


def load(name):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / (name + ".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


runtime = load("privileged-runtime")
installer = load("install-github-cli")


def predecessor(name):
    return subprocess.check_output(["git", "show", f"v1.7.4:deploy/scripts/{name}"], text=True)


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
        return os.stat_result(fields, {"st_ctime_ns": info.st_ctime_ns})


class FilesystemTest(unittest.TestCase):
    def setUp(self):
        self.addCleanup(os.umask, os.umask(0o022))
        self.root = Path(self.enterContext(TemporaryDirectory(prefix="runtime-test-")))
        self.host = HostFixture(str(self.root))
        self.enterContext(patch.object(runtime, "os", self.host))

    def write(self, path, content="", mode=0o644):
        target = self.root / path
        target.parent.mkdir(parents=True, exist_ok=True, mode=0o755)
        target.write_text(content)
        target.chmod(mode)
        return target


class Runtime(FilesystemTest):
    def setUp(self):
        super().setUp()
        self.enterContext(patch.multiple(runtime, APP=str(self.root), SERVER=str(self.root / "server"),
                                         LOCAL_BIN=str(self.root / "local"), LIBEXEC=str(self.root / "libexec")))

    def capture_launch(self):
        self.enterContext(patch.object(self.host, "fchdir"))
        self.enterContext(patch.object(self.host, "set_inheritable"))
        return self.enterContext(patch.object(self.host, "execve"))

    def run_snapshot(self, argv, env):
        # Run at the exec boundary, while the manifest is still open.
        fd, inheritable = self.host.set_inheritable.call_args.args
        self.assertTrue(inheritable)
        self.assertTrue(fcntl.fcntl(fd, fcntl.F_GET_SEALS) & fcntl.F_SEAL_WRITE)
        os.lseek(fd, 0, os.SEEK_SET)
        return subprocess.run([os.environ["FIXTURE_NODE"], *argv[1:]], env=env, pass_fds=(fd,),
                              capture_output=True, text=True, timeout=10)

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

    def test_dispatch_uses_selected_release_and_installed_entries(self):
        launch = self.capture_launch()
        active, bootstrap, controller = self.updater()
        confirmed = self.write("host-runtime/bin/node", mode=0o755)
        (self.root / "host-runtime/confirmed").symlink_to(".")
        release = self.write("releases/v1/deploy/scripts/refresh-host-runtime.mjs")
        (self.root / "current").symlink_to("releases/v1")
        boot = self.write("updater/host-mutation-v1/host-mutation-boot.mjs")
        server = self.write("server/deploy/scripts/n624-latex-server.mjs")
        bundled = self.write("runtime/bin/node", mode=0o755)
        for args, node, script, options in (
            (["runtime-refresh"], confirmed, release, []),
            (["runtime-refresh", "--recover"], confirmed, release, ["--recover"]),
            (["host-boot", "provision"], confirmed, boot, ["provision"]),
            (["server-help"], bundled, server, ["setup", "--help"]),
            (["updater-status"], active, bootstrap / "updater-bootstrap.mjs", ["status"]),
            (["updater-controller"], active, controller, []),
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

    def updater(self):
        active = self.write("host-runtime/node-26.13.0-corepack-0.34.6/bin/node", mode=0o755)
        (self.root / "host-runtime/active").symlink_to(active.parent.parent.name)
        bootstrap = self.root / "updater/bootstrap-v1"
        for name in (*runtime.BOOTSTRAP_V1, "mutation-lock.mjs"):
            self.write(bootstrap / name, (SCRIPTS / name).read_text())
        controller = self.write("libexec/latex-renderer-updater-controller.mjs")
        self.write("libexec/latex-renderer-updater-transport.mjs")
        self.enterContext(patch.dict(os.environ, UPDATE_DEPLOY_USER="deploy",
                                     UPDATE_MANAGER_TOKEN_FILE=self.token))
        return active, bootstrap, controller

    token = "/run/credentials/latex-renderer-update-manager.service/update-manager-token"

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
            self.assertEqual(launch.call_args.args[2], runtime.service_environment())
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

    def boot_fixture(self):
        self.write("host-runtime/bin/node", mode=0o755)
        (self.root / "host-runtime/confirmed").symlink_to(".")
        boot = self.write("updater/host-mutation-v1/host-mutation-boot.mjs")
        release = self.root / "releases/first"
        self.enterContext(patch.dict(os.environ, LATEX_RENDERER_RECOVERY_RELEASE=str(release)))
        (self.root / "current").symlink_to(release)
        dep = self.write(release / "node_modules/.pnpm/dependency/index.js", "module.exports = 'verified';")
        (release / "node_modules/dependency").symlink_to(".pnpm/dependency")
        return boot, release, dep

    def test_finish_requires_queued_generation_even_if_current_changed(self):
        launch = self.capture_launch()
        boot, release, _ = self.boot_fixture()
        (self.root / "current").unlink()
        self.write("releases/other/deploy/scripts/unused.mjs")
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
        archive = subprocess.check_output([
            "git", "archive", "v1.7.4", "deploy/scripts", "deploy/lan-https", "packages/server-setup-core",
        ])
        subprocess.run(["tar", "-xf", "-", "-C", release], input=archive, check=True)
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
        runtime.main(["host-boot", "finish"])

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
        self.write(scripts / "wait-rootless-docker.sh", "exit 0")
        restore = (SCRIPTS / "restore-managed-runtime.sh").read_text()
        self.write(scripts / "restore-managed-runtime.sh", f"""
id() {{ echo 0; }}
chown() {{ :; }}
getent() {{ echo user; }}
TMPDIR='{self.root}/restore'
RENDERER_ENV_FILE='{self.root}/renderer.env'
""" + restore.replace("/usr/local/bin/node", os.environ["FIXTURE_NODE"]))
        manager = self.write(scripts / "image-manager.mjs", """
if (!globalThis[Symbol.for('latex-renderer.runRecovery')]) throw new Error('missing preload');
console.log(process.argv[2]);
""")
        # Stand in only for systemd's --pipe forwarding. Run both Node children
        # and the real restore shell, including their complete stdin transfer.
        boot.write_text(f"""
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import {{syncBuiltinESMExports}} from 'node:module';
import {{copyFileSync, renameSync}} from 'node:fs';
import {{setupRuntimeRecoveryArgs, runSetupRecoveryCommand, recoverSetupRuntime}} from '{wrapper}';
const exec = childProcess.execFileSync;
childProcess.execFileSync = (command, args, options) => {{
  if (command !== '/usr/bin/systemd-run') return exec(command, args, options);
  assert(args.includes('--pipe'));
  return exec(process.execPath, args.slice(args.indexOf('/usr/local/bin/node') + 1), options);
}};
syncBuiltinESMExports();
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
            result = self.run_snapshot(argv, env)
            self.assertEqual(result.returncode, 0, result.stderr)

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
        self.write("releases/v1/deploy/scripts/refresh-host-runtime.mjs")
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
        with self.assertRaisesRegex(ValueError, "Unsupported host link"):
            runtime.main(["runtime-refresh"])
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
        self.write("releases/v1/deploy/scripts/refresh-host-runtime.mjs")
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

    def package(self, base=Path("."), **metadata):
        entry = self.write(base / "corepack/dist/entrypoint.cjs")
        self.write(base / "corepack/dist/lib/check.cjs")
        self.write(base / "corepack/package.json", json.dumps({
            "name": "corepack", "version": "0.34.6",
            "bin": {"corepack": "./dist/entrypoint.cjs"},
        } | metadata))
        return entry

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
        node = self.write("bin/node", "registered node", mode=0o755)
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
            self.assertEqual(env, runtime.service_environment())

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
    if sys.argv[1:2] == ["exec-node"]:
        exec_node(*sys.argv[2:])
    else:
        unittest.main()
