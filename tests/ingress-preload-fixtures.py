"""Exercise the generated Node preload with synthetic lock and process primitives."""
import base64
import fcntl
from functools import cache
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
from types import SimpleNamespace
import runpy
import shutil
import subprocess
import sys
from time import monotonic
import unittest
from unittest.mock import mock_open, patch


fixtures = runpy.run_path(str(Path(__file__).with_name("privileged-runtime-fixtures.py")))
runtime = fixtures["runtime"]
Operation = runtime.IngressOperation
scripts = fixtures["SCRIPTS"]


# Only the test harness runs an earlier import. No command can reach the host.
INJECT = r"""
import cp from 'node:child_process';
import {EventEmitter} from 'node:events';
import {writeSync} from 'node:fs';
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
const fault = process.env.FAULT;
const read = fs.readFile;
const sensitive = 'private fixture contents';
let stats = 0, proofs = 0;
fs.lstat = fs.realpath = fs.open = fs.readdir = async () => {
  writeSync(1, 'unexpected filesystem access ');
  throw Error(sensitive);
};
fs.stat = async (path, options) => {
  if (path !== '/proc/self/fd/17' || !options.bigint) {
    writeSync(1, 'unexpected stat ');
    throw Error('unexpected stat');
  }
  stats++;
  if (fault === 'vanished' && stats === 2) throw Object.assign(Error(sensitive), {code:'ENOENT'});
  const replaced = (fault === 'changed' && stats === 2) || (fault === 'rebound' && stats > 2);
  return {dev:3n, ino:replaced ? 10n : 9n, isFile:() => fault !== 'directory'};
};
fs.readFile = async (path, encoding) => {
  if (path instanceof URL && path.pathname.endsWith('/deploy/systemd/latex-renderer-ingress.service'))
    return read(path, encoding);
  if (path !== '/proc/self/fdinfo/17' || encoding !== 'utf8') {
    writeSync(1, 'unexpected read ');
    throw Error(sensitive);
  }
  proofs++;
  if (fault === 'hidepid') throw Object.assign(Error(sensitive), {code:'EACCES'});
  const line = 'lock:\t1: FLOCK  ADVISORY  WRITE -1 00:03:9 0 EOF';
  if (fault === 'unlocked' || (fault === 'lost' && proofs === 2)) return 'pos:\t0\n';
  if (fault === 'rebound' && proofs > 1) return line.replace(':9 ', ':10 ') + '\n';
  const substitutions = {
    shared:['WRITE', 'READ'], posix:['FLOCK', 'POSIX'], partial:['0 EOF', '1 EOF'],
    short:['0 EOF', '0 5'], device:['00:03', '01:03'], minor:['00:03', '00:04'],
    wrongInode:[':9 ', ':10 '], suffix:['EOF', 'EOF extra'],
  };
  return 'pos:\t0\n' + (substitutions[fault] ? line.replace(...substitutions[fault]) : line) + '\n';
};
for (const key of Object.keys(cp)) cp[key] = function () { writeSync(1, 'fallback '); };
cp.execFileSync = (file, args, options) => {
  writeSync(1, file + ' ' + args.join(' ') + ' ');
  return options.cwd === '/' && options.env.LANG === 'C' ? 'checked' : 'unsafe';
};
cp.spawn = (file, args, options) => {
  writeSync(1, file + ':' + options.stdio[3] + ' ');
  const child = Object.assign(new EventEmitter(), {pid: 999, kill() { writeSync(1, 'kill '); }});
  queueMicrotask(() => child.emit('close', 0));
  return child;
};
syncBuiltinESMExports();
"""

PROVIDER = """
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {writeSync} from 'node:fs';
import {runIngressPreload} from './ingress-preload.mjs';
const group = ['/usr/bin/getent', ['group', 'latex-renderer'], {encoding:'utf8', timeout:10000}];
export async function prepareIngress(operation) {
  assert.throws(() => execFileSync(...group));
  await assert.rejects(runIngressPreload('apply', null, null), /Denied/);
  const file = {dev:3n, ino:9n, uid:0n, gid:902n, mode:0o440n, nlink:1n, isFile:() => true};
  const binding = operation === 'recover-stopped' ? undefined :
    operation === 'apply' ? {automatic:false, uid:901, gid:902} : {automatic:false};
  let saved, transaction;
  return {
    binding,
    host: {
      handle:{fd:17}, inherited:true, fstatSync:() => file, lstatSync:() => file,
      heldMutationIdentity:assert.fail,
      execFileSync:assert.fail, spawn:assert.fail,
    },
    compose(factory, run, runtime, verification) {
      saved = runtime;
      if (operation === 'recover-stopped') assert.equal(verification, undefined);
      else assert.deepEqual(Object.keys(verification).sort(), ['verifyIngressInterface','verifyServingRoutes']);
      assert.equal(typeof runtime.port, operation === 'apply' ? 'function' : 'undefined');
      assert.equal(runtime.checkIngressCandidate, undefined);
      transaction = factory(run);
      return transaction;
    },
    async close() {
      await transaction?.checkRevocation();
      assert.throws(() => execFileSync(...group), /Denied ingress process operation/);
      assert.throws(() => spawn('/usr/bin/flock', [], {}));
      if (saved) {
        assert.throws(() => saved.execFileSync(...group));
        if (saved.port) assert.throws(saved.port);
      }
      writeSync(1, 'closed');
    },
  };
}
"""

ENTRY = """
import assert from 'node:assert/strict';
import cp, {execFileSync, spawn, spawnSync} from 'node:child_process';
import alias from 'child_process';
import {writeSync} from 'node:fs';
const group = ['/usr/bin/getent', ['group', 'latex-renderer'], {encoding:'utf8', timeout:10000}];
const reload = ['/usr/bin/systemctl', ['reload', 'latex-renderer-ingress.service'], {
  cwd:'/', env:{PATH:'/usr/bin:/bin', LANG:'C'}, encoding:'utf8', stdio:['ignore','pipe','ignore'],
  timeout:37, killSignal:'SIGKILL', maxBuffer:65536,
}];
assert.throws(() => execFileSync(...group));
process.argv.push('--apply');
process.env.INGRESS_OPERATION = 'apply';
export function ingressCommandRunner(exec) {
  assert.equal(exec, execFileSync);
  return () => exec(...reload);
}
export function createIngressReload(run, checks) {
  async function invoke(method) {
    writeSync(1, method + ' ');
    await assert.rejects(checks.heldMutationIdentity('123', 17), /Cannot verify ingress/);
    await assert.rejects(checks.heldMutationIdentity('self', 18), /Cannot verify ingress/);
    await assert.rejects(checks.authenticationChangeStatus(), /Cannot verify ingress/);
    assert.equal(execFileSync(...group), 'checked');
    for (const api of [cp, alias, process.getBuiltinModule('child_process')]) {
      assert.equal(Object.isFrozen(api), true);
      for (const name of ['exec', 'execFile', 'execSync', 'spawnSync', 'fork'])
        assert.throws(() => api[name](...group), /Denied/);
      assert.throws(() => new api.ChildProcess(), /Denied/);
      assert.throws(() => api.execFileSync(...group, {}));
      assert.throws(() => api.execFileSync('/usr/bin/id', ['-u'], group[2]));
      assert.throws(() => api.spawn('/usr/bin/setpriv', [], {}));
      assert.throws(() => api.spawn('/usr/bin/flock', [], {}));
      assert.throws(() => api.execFileSync('/usr/bin/systemctl',
        ['restart', 'latex-renderer-ingress.service'], reload[2]));
      if (method === 'stopped') assert.throws(() => api.execFileSync(...reload));
    }
    assert.throws(() => spawnSync(...group), /Denied/);
    for (const name of ['kill', '_kill', 'binding', 'dlopen', 'execve', '_getActiveHandles'])
      assert.throws(() => process[name](), /Denied/);
    for (const name of ['worker_threads', 'module', 'cluster', 'vm', 'diagnostics_channel', 'async_hooks']) {
      assert.throws(() => process.getBuiltinModule(name), /Denied/);
      await assert.rejects(import('node:' + name));
    }
    const preload = process.execArgv.find(flag => flag.startsWith('--import=data:')).slice(9);
    for (const url of [process.env.HOST, './other.cjs', 'data:text/javascript,export default 1', preload])
      await assert.rejects(import(url));
    if (method !== 'stopped') assert.equal(run(), 'checked');
    return method === 'apply' ? 'unchanged' : 'idle';
  }
  return {
    apply:() => invoke('apply'), recover:stopped => invoke(stopped ? 'stopped' : 'online'),
    async checkRevocation() {
      await assert.rejects(checks.heldMutationIdentity('self', 17), /Cannot verify ingress/);
      await assert.rejects(checks.authenticationChangeStatus(), /Cannot verify ingress/);
    },
  };
}
"""


@cache
def module_bytes(path):
    # Only immutable checkout inputs are shared. Every test writes fresh inodes.
    return (scripts.parents[1] / path).read_bytes()


class PreloadFixture(fixtures["RuntimeFixture"]):
    guard = runtime
    release_id = "first"
    review = ("runtime-review", "idle-review", "operator-settings", "psi-limit", "production-profile", "attachment-origins", "attachment-settings", "runtime-settings",
              "output-mode", "backup-preflight", "backup-schedule", "deployment-review",
              "authentication-review", "profile-model", "browser-auth-selection")

    def copy_modules(self, root, directory, names):
        (root / directory).mkdir(parents=True, exist_ok=True)
        for name in names:
            path = Path(directory) / (name + ".mjs")
            # RuntimeFixture sets umask 022, so new modules have mode 0644.
            (root / path).write_bytes(module_bytes(path))

    def setUp(self):
        super().setUp()
        self.trusted = self.root / "server"
        self.release = self.root / "releases" / self.release_id
        self.before = self.root / "inject.mjs"
        self.core = ("ingress-nginx", "ingress-review", "profile-shape", "lan-https",
                     "public-routing-nginx", "public-routing", "public-static-nginx")
        self.copy_modules(self.trusted, "deploy/scripts", (
            "ingress-preload", "ingress-runtime", "ingress-runtime-commands", "ingress-runtime-checks",
            "ingress-candidate-host", "ingress-socket-evidence", "mutation-lock"))
        self.copy_modules(self.trusted, "packages/server-setup-core/src", self.core)
        self.provider = self.trusted / "deploy/scripts/ingress-runtime-host.mjs"
        self.entry = self.release / "deploy/scripts/ingress-reload-entry.mjs"

    def copy_online(self, *, automatic):
        self.copy_modules(self.trusted, "deploy/scripts", (
            "ingress-serving-routes", "ingress-route-evidence", "ingress-transport"))
        self.copy_modules(self.trusted, "packages/shared/src", ("standalone-probe",))
        if automatic:
            self.copy_modules(self.trusted, "deploy/scripts", ("ingress-lan-bridge", "ingress-lan-configuration", "environment"))
            self.copy_modules(self.trusted, "deploy/lan-https", ("binary", "configuration"))
            self.copy_modules(self.trusted, "packages/server-setup-core/src", self.review)

    def snapshots(self):
        return (self.guard.check_code_tree(str(self.trusted)),
                self.guard.check_code_tree(str(self.release), release=True))

    def launch(self, operation, *, change=None):
        env = {"HOST": self.provider.as_uri(), "INGRESS_OPERATION": "recover-stopped"}
        with self.guard.snapshot_option(self.snapshots(), ingress=operation, environment=env) as options:
            if change:
                change(env)
            return subprocess.run(
                [os.environ["FIXTURE_NODE"], "--import=" + self.before.as_uri(), *options,
                 "-e", "console.log('second main')", "--", "apply", "--recover-online"],
                env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=10)


class IngressPreload(PreloadFixture):
    def setUp(self):
        super().setUp()
        self.write(self.before, INJECT)
        self.copy_online(automatic=False)
        self.write(self.provider, PROVIDER)
        self.write(self.entry, ENTRY)
        self.write(self.entry.parent / "other.cjs", "module.exports = 1;")
        self.write(self.entry.parent / "ingress-preload.mjs", "throw Error('release shadow');")

    def test_operation_is_bound_and_never_falls_through(self):
        for operation, method in ((Operation.STOPPED, "stopped"), (Operation.ONLINE, "online"),
                                  (Operation.APPLY, "apply")):
            with self.subTest(operation=operation):
                result = self.launch(operation)
                reload = "" if operation is Operation.STOPPED else "/usr/bin/systemctl reload latex-renderer-ingress.service "
                self.assertEqual(result.returncode, 0, (result.stdout, result.stderr[-500:]))
                self.assertEqual(result.stdout, method + " /usr/bin/getent group latex-renderer " + reload + "closed")

    def test_flock_rebuilds_stdio_and_hides_the_child(self):
        self.provider.write_text(PROVIDER.replace("inherited:true", "inherited:false"))
        self.entry.write_text(ENTRY.replace("writeSync(1, method + ' ');", """
          assert.throws(() => execFileSync(...group));
          const args = ['--exclusive','--nonblock','--conflict-exit-code','75','3'];
          assert.throws(() => spawn('/usr/bin/flock', args, {stdio:['ignore','ignore','ignore',18]}));
          const events = spawn('/usr/bin/flock', args, {stdio:['ignore','ignore','ignore',17]});
          assert.equal(events.pid, undefined);
          assert.equal(events.kill, undefined);
          await new Promise((resolve, reject) => events.once('close', resolve).once('error', reject));
        """))
        result = self.launch(Operation.STOPPED)
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertEqual(result.stdout, "/usr/bin/flock:17 /usr/bin/getent group latex-renderer closed")

    def test_failure_revokes_before_close_without_reporting_child_data(self):
        self.entry.write_text(ENTRY.replace("return method === 'apply' ? 'unchanged' : 'idle';",
                                           "throw new Error('private payload');"))
        result = self.launch(Operation.APPLY)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, "apply /usr/bin/getent group latex-renderer "
                                        "/usr/bin/systemctl reload latex-renderer-ingress.service closed")
        self.assertNotIn("private payload", result.stdout + result.stderr)

    def test_release_import_failure_closes_before_main(self):
        self.entry.write_text("import 'node:worker_threads';")
        result = self.launch(Operation.STOPPED)
        self.assertEqual((result.returncode, result.stdout), (1, "closed"))

    def test_bad_lock_and_early_release_import_prevent_dispatch(self):
        self.entry.write_text("import {writeSync} from 'node:fs'; writeSync(1, 'loaded');")
        result = self.launch(Operation.ONLINE, change=lambda env: env.update(FAULT="unlocked"))
        self.assertEqual((result.returncode, result.stdout), (1, "closed"))
        self.provider.write_text(f"import {self.entry.as_uri()!r};\n" + PROVIDER)
        result = self.launch(Operation.STOPPED)
        self.assertEqual((result.returncode, result.stdout), (1, ""))

    def test_manifest_transport_and_source_changes_fail_closed(self):
        def replace_source(env):
            self.provider.write_text(PROVIDER + "\n// changed after admission")

        def replace_both(env):
            replace_source(env)
            env["LATEX_RENDERER_MANIFEST_0"] = runtime.encode_manifest(runtime.module_manifest(self.snapshots()))

        for change in (replace_source, replace_both):
            self.provider.write_text(PROVIDER)
            result = self.launch(Operation.APPLY, change=change)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(result.stdout, "")

    def test_rejects_mixed_dispatch_and_substituted_sources(self):
        trees = self.snapshots()
        for options in (dict(action="update"), dict(guarded_node=("node", 3, "entry")),
                        dict(policy_path=str(self.entry)), dict(legacy_release=str(self.release))):
            with self.assertRaises(ValueError), runtime.snapshot_option(
                    trees, ingress=Operation.APPLY, environment={}, **options):
                self.fail("mixed dispatch")
        for operation in ("apply", "recover-online", [Operation.STOPPED, Operation.APPLY], False, None):
            with self.assertRaises(ValueError), runtime.snapshot_option(trees, ingress=operation, environment={}):
                self.fail("untrusted operation")
        for key in ("NODE_OPTIONS", "NODE_PATH", "NODE_CHANNEL_FD", "LD_PRELOAD"):
            with self.assertRaises(ValueError), runtime.snapshot_option(
                    trees, ingress=Operation.ONLINE, environment={key: str(self.entry)}):
                self.fail("injected runtime settings")
        self.provider.unlink()
        for invalid in ((), trees[::-1], trees[1:], trees + trees[:1], self.snapshots()):
            with self.assertRaises(ValueError), runtime.snapshot_option(invalid, ingress=Operation.ONLINE, environment={}):
                self.fail("invalid ingress snapshots")


RELEASE_INJECT = INJECT + r"""
const {properties} = JSON.parse(process.env.FIXTURE_INSTALLATION);
cp.execFileSync = (file, args, options) => {
  if (options.cwd !== '/' || options.env.LANG !== 'C') throw Error('unexpected options');
  if (file === '/usr/bin/getent') {
    writeSync(1, 'group ');
    return 'latex-renderer:x:901:\n';
  }
  if (file !== '/usr/bin/busctl') throw Error('unexpected command');
  const property = args.at(-1);
  if (property === 'Id') writeSync(1, 'unit ');
  return JSON.stringify({data:properties[property]});
};
const settings = '/etc/latex-renderer';
const auth = settings + '/authentication-transaction';
let snapshots = 0;
fs.realpath = async path => fault === 'alias' && path === auth ? '/other' : path;
fs.lstat = async (path, options) => {
  function absent(code='ENOENT') {
    throw Object.assign(Error(sensitive), {code, syscall:'lstat', path});
  }
  if (path === '/' || path === '/etc' || path === settings || path === auth) {
    if (!options.bigint) throw Error('missing bigint metadata');
    if (path === '/' && ++snapshots === 1) writeSync(1, 'auth ');
    if (path === settings && fault === 'missing-parent') absent();
    if (path === auth) {
      if (fault === 'no-root' || (fault === 'appeared' && snapshots === 1) ||
          (fault === 'disappeared' && snapshots === 2)) absent();
      if (fault === 'root-denied') absent('EACCES');
    }
    return {
      dev:4n, ino:path === auth && fault === 'replaced' ? BigInt(snapshots) : 7n,
      ctimeNs:path === settings && fault === 'unstable' ? BigInt(snapshots) : 1n,
      uid:path === auth && fault === 'owner' ? 1n : 0n,
      mode:path === auth ? (fault === 'mode' ? 0o750n : 0o700n) :
           path === settings && fault === 'writable' ? 0o775n : 0o755n,
      isDirectory:() => !(path === auth && fault === 'symlink') &&
                         !(path === '/etc' && fault === 'linked-parent'),
    };
  }
  if (path === auth + '/journal.json') {
    if (fault === 'inaccessible') absent('EACCES');
    if (fault === 'io') absent('EIO');
    if (fault === 'uncertain') throw Object.assign(Error(sensitive), {code:'ENOENT'});
    if (fault === 'indeterminate') return null;
    if (['auth', 'malformed', 'journal-link'].includes(fault) ||
        (fault === 'late-auth' && snapshots > 4))
      return {isFile:() => fault !== 'journal-link', size:fault === 'malformed' ? 0n : 100n};
    absent();
  }
  if (path === auth + '/.journal.tmp' || path === settings + '/.authentication-env.tmp') {
    if (path.endsWith('/' + fault)) return {};
    absent();
  }
  const restore = '/var/lib/latex-renderer-restore/';
  const setup = '/etc/latex-renderer/installation-transaction/journal.json';
  const marker = new Map([
    [restore + 'pending.json', 'pending'], [restore + 'resume.json', 'resume'],
    [setup, 'setup'], [setup + '.server-setup-tmp', 'staging'],
  ]).get(path);
  if (!marker) throw Error('unexpected host access');
  if (fault === 'uncertain-setup' && marker === 'setup')
    throw Object.assign(Error(sensitive), {code:'ENOENT'});
  if (marker === process.env.FAULT) {
    writeSync(1, marker + ' ');
    return {};
  }
  throw Object.assign(Error('absent'), {code:'ENOENT', syscall:'lstat', path});
};
syncBuiltinESMExports();
"""

RELEASE_PROVIDER = """
import assert from 'node:assert/strict';
import { writeSync } from 'node:fs';
import { acquireMutationLockOnHandle } from './mutation-lock.mjs';
import { installationStore } from './server-install-files.mjs';
import { installationSnapshotDigest } from './server-install-transaction.mjs';

export async function prepareIngress(operation, inspect) {
  const {files, journal} = JSON.parse(process.env.FIXTURE_INSTALLATION);
  const bytes = JSON.stringify({journal, sha256:installationSnapshotDigest(journal)}) + '\\n';
  const fault = process.env.FAULT;
  const log = value => writeSync(1, value + ' ');
  const file = {dev:3n, ino:9n, uid:0n, gid:901n, mode:0o440n, nlink:1n, isFile:() => true};
  const handle = {fd:17, async close() { log('handle'); }};
  const inherited = operation !== 'recover-online';
  const host = {
    handle, inherited, fstatSync:() => file, lstatSync:() => file,
    heldMutationIdentity:assert.fail,
  };
  const binding = operation === 'recover-stopped' ? undefined :
    operation === 'apply' ? {automatic:true, uid:900, gid:901} : {automatic:true};
  let owner;
  return {
    host, binding,
    compose(factory, run, runtime, verification) {
      assert.throws(() => process.getBuiltinModule('async_hooks'), /Denied/);
      if (operation === 'recover-stopped') assert.equal(verification, undefined);
      else {
        assert.equal(typeof verification.checkLanBridge, binding.automatic ? 'function' : 'undefined');
        const review = binding.automatic ? journal.ingress : JSON.parse(process.env.FIXTURE_INSTALLATION).custom;
        assert.throws(() => verification.verifyIngressInterface(review, {local:[{address:review.listenAddress}]}), /Denied/);
      }
      const reload = factory(() => { log('policy'); return operation === 'apply'; }, {
        run, euid:() => 0,
        async acquireMutationLock() {
          if (!inherited) owner = await acquireMutationLockOnHandle(handle);
          return {fd:fault === 'descriptor' ? 18 : handle.fd, async release() { log('release'); }};
        },
        async openHostMutationLockForPath(path, uid) {
          assert.deepEqual([path, uid], ['/run/latex-renderer-mutation', 0]);
          return {stat:async () => ['inode', 'rebound'].includes(fault) ? {...file, ino:10n} : file,
                  async close() { log('checked'); }};
        },
        heldMutationIdentity:assert.fail, authenticationChangeStatus:assert.fail,
        installationStore(gid) {
          const store = installationStore(gid);
          store.privateRoot = async () => {};
          store.write = () => { log('write'); assert.fail(); };
          store.read = async ({path}) => {
            if (path === '/etc/latex-renderer/installation-transaction/ingress-reload.json') {
              if (inspect) await inspect(verification);
              if (fault === 'corrupt') return 'invalid journal';
              return operation === 'recover-stopped' ? bytes : null;
            }
            assert(Object.hasOwn(files, path));
            return files[path];
          };
          return store;
        },
        transport:{verifyIngressInterface:assert.fail, verifyServingRoutes:assert.fail},
        checkIngressCandidate:assert.fail, checkLanBridge:assert.fail,
      });
      return {
        apply:reload.apply,
        async recover(stopped) {
          if (fault === 'io') {
            await assert.rejects(reload.recover(stopped), error =>
              error.message === 'Cannot verify ingress prerequisites' && !error.cause &&
              !error.stack.includes('private fixture contents'));
            log('redacted');
            throw Error('expected veto');
          }
          const result = await reload.recover(stopped);
          log(result);
          return result;
        },
      };
    },
    async close() {
      await owner?.release();
      writeSync(1, 'closed');
    },
  };
}
"""


class ReleaseFixture(PreloadFixture):
    def setUp(self):
        super().setUp()
        # Copy the real entry and its complete import graph byte for byte.
        # The ordinary setup, update and inherited-lock modules are absent.
        store = ("server-install-files", "server-install-store", "server-install-transaction")
        self.copy_modules(self.trusted, "deploy/scripts", store)
        self.copy_modules(self.release, "deploy/scripts", store + (
            "environment", "ingress-reload-entry", "ingress-reload", "ingress-reload-store", "ingress-reload-observer",
            "ingress-installation", "ingress-lan-configuration", "ingress-legacy-reload", "ingress-worker-evidence",
            "ingress-candidate-host", "ingress-socket-evidence", "mutation-lock", "server-setup-units"))
        self.copy_modules(self.release, "deploy/lan-https", ("configuration",))
        self.copy_modules(self.release, "packages/server-setup-core/src", self.core + self.review +
                          ("ingress-management", "ingress-tls"))
        unit = Path("deploy/systemd/latex-renderer-ingress.service")
        self.write(self.release / unit, (scripts.parents[1] / unit).read_text())

    def invoke(self, operation, fault=""):
        return self.launch(operation, change=lambda env: env.update(
            FAULT=fault, FIXTURE_INSTALLATION=os.environ["FIXTURE_INSTALLATION"]))


class ReleasePreload(ReleaseFixture):
    def setUp(self):
        super().setUp()
        self.copy_online(automatic=True)
        self.write(self.provider, RELEASE_PROVIDER)
        self.write(self.before, RELEASE_INJECT)

    def test_real_release_with_inherited_and_new_lock(self):
        stopped = self.invoke(Operation.STOPPED)
        self.assertEqual((stopped.returncode, stopped.stdout), (
            0, "checked auth group policy group unit policy group unit release pending-health closed"))
        online = self.invoke(Operation.ONLINE)
        self.assertEqual((online.returncode, online.stdout), (
            0, "/usr/bin/flock:17 checked auth group release idle handle closed"))
        veto = self.invoke(Operation.APPLY)
        self.assertEqual((veto.returncode, veto.stdout), (1, "checked auth group policy release closed"))

    def test_missing_private_directory_under_stable_parents_is_idle(self):
        result = self.invoke(Operation.ONLINE, "no-root")
        self.assertEqual((result.returncode, result.stdout), (
            0, "/usr/bin/flock:17 checked auth group release idle handle closed"))

    def test_fdinfo_must_prove_held_whole_file_lock_on_the_same_description(self):
        for fault in ("unlocked", "shared", "posix", "partial", "short", "device", "minor",
                      "wrongInode", "suffix", "directory", "changed", "vanished", "hidepid"):
            with self.subTest(fault=fault):
                result = self.invoke(Operation.STOPPED, fault)
                self.assertEqual((result.returncode, result.stdout), (1, "closed"))
                self.assertNotIn("private fixture contents", result.stderr)
        fresh = self.invoke(Operation.ONLINE, "unlocked")
        self.assertEqual((fresh.returncode, fresh.stdout), (1, "/usr/bin/flock:17 handle closed"))

    def test_authentication_requires_proven_absence_and_stable_safe_directories(self):
        for fault in ("malformed", "journal-link", "inaccessible", "uncertain", "indeterminate",
                      "owner", "mode", "symlink", "alias", "root-denied", "appeared",
                      "disappeared", "replaced", "unstable", "missing-parent", "linked-parent",
                      "writable", ".journal.tmp", ".authentication-env.tmp"):
            with self.subTest(fault=fault):
                result = self.invoke(Operation.STOPPED, fault)
                self.assertEqual((result.returncode, result.stdout), (1, "checked auth release closed"))
                self.assertNotIn("private fixture contents", result.stderr)
        for operation in (Operation.ONLINE, Operation.APPLY):
            with self.subTest(operation=operation):
                result = self.invoke(operation, "auth")
                expected = ("checked auth release closed" if operation == Operation.APPLY else
                            "/usr/bin/flock:17 checked auth release handle closed")
                self.assertEqual((result.returncode, result.stdout), (1, expected))

    def test_authentication_error_is_redacted_before_returning_to_the_provider(self):
        result = self.invoke(Operation.STOPPED, "io")
        self.assertEqual((result.returncode, result.stdout), (1, "checked auth release redacted closed"))
        self.assertNotIn("private fixture contents", result.stderr)

    def test_real_release_refuses_unproved_lock_and_conflicting_journals(self):
        for fault, trace in (
            ("descriptor", ""), ("inode", "checked "), ("lost", "checked "), ("rebound", "checked "),
            ("pending", "pending "), ("resume", "resume "), ("auth", "checked auth "),
            ("setup", "checked auth group setup "), ("staging", "checked auth group staging "),
            ("corrupt", "checked auth group "),
        ):
            with self.subTest(fault=fault):
                result = self.invoke(Operation.STOPPED, fault)
                self.assertEqual((result.returncode, result.stdout), (1, trace + "release closed"))

    def test_real_release_requires_verified_imports(self):
        dependency = self.entry.with_name("ingress-installation.mjs")
        dependency.unlink()
        result = self.invoke(Operation.ONLINE)
        self.assertEqual((result.returncode, result.stdout), (1, "closed"))

    def test_release_copy_cannot_replace_missing_host_checks(self):
        checks = self.provider.with_name("ingress-runtime-checks.mjs")
        checks.rename(self.entry.with_name(checks.name))
        with self.assertRaises(ValueError), runtime.snapshot_option(
                self.snapshots(), ingress=Operation.ONLINE, environment={}):
            self.fail("missing trusted checks")


class OnlineVerification(ReleaseFixture):
    def setUp(self):
        super().setUp()
        # Synthetic evidence only. Fail visibly if an implementation reaches
        # for any default transport or enumerates the machine's interfaces.
        self.write(self.before, RELEASE_INJECT + """
import net from 'node:net';
import tls from 'node:tls';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
net.connect = tls.connect = http.request = https.request = os.networkInterfaces = () => {
  writeSync(1, 'unexpected transport ');
  throw Error('unexpected transport');
};
syncBuiltinESMExports();
""")
        fixture = Path(__file__).with_name("fixtures") / "ingress-online-verification.mjs"
        self.write(self.provider.with_name("exercise.mjs"), fixture.read_text())
        self.write(self.provider, """
import assert from 'node:assert/strict';
import {writeSync} from 'node:fs';
import {prepareIngress as prepare} from './fixture-provider.mjs';
import {exercise} from './exercise.mjs';
export async function prepareIngress(operation) {
  const installation = JSON.parse(process.env.FIXTURE_INSTALLATION);
  let saved;
  const context = await prepare(operation, async checks => {
    // Apply and the observer both read the journal before the policy veto.
    if (saved !== undefined) {
      assert.strictEqual(checks, saved);
      return;
    }
    saved = checks;
    await exercise(checks, context.binding.automatic, installation);
    writeSync(1, 'verified ');
  });
  return {...context, async close() {
    if (saved) {
      const review = context.binding.automatic ? installation.journal.ingress : installation.custom;
      assert.throws(() => saved.verifyIngressInterface(review, {}), /Denied/);
      assert.throws(() => saved.verifyServingRoutes(review), /Denied/);
      if (saved.checkLanBridge) assert.throws(() => saved.checkLanBridge(review), /Denied/);
    }
    await context.close();
  }};
}
""")

    def prepare_online(self, automatic):
        self.copy_online(automatic=automatic)
        source = RELEASE_PROVIDER if automatic else RELEASE_PROVIDER.replace("automatic:true", "automatic:false")
        self.write(self.provider.with_name("fixture-provider.mjs"), source)

    def test_checked_custom_tls_and_route_evidence_without_lan_or_candidate_probe(self):
        self.prepare_online(False)
        result = self.invoke(Operation.ONLINE)
        self.assertEqual((result.returncode, result.stdout), (
            0, "/usr/bin/flock:17 checked auth group verified release idle handle closed"))

    def test_checked_automatic_backend_and_lan_verification(self):
        self.prepare_online(True)
        for operation, code, expected in (
                (Operation.ONLINE, 0, "/usr/bin/flock:17 checked auth group verified release idle handle closed"),
                (Operation.APPLY, 1, "checked auth group verified policy release closed")):
            with self.subTest(operation=operation):
                result = self.invoke(operation)
                self.assertEqual((result.returncode, result.stdout), (code, expected))

    def test_imports_fail_before_release_and_never_use_a_release_copy(self):
        self.prepare_online(True)
        self.write(self.entry, "import {writeSync} from 'node:fs'; writeSync(1, 'loaded');")
        for name in ("deploy/scripts/ingress-transport.mjs", "deploy/scripts/ingress-route-evidence.mjs",
                     "deploy/lan-https/binary.mjs", "packages/shared/src/standalone-probe.mjs"):
            with self.subTest(name=name):
                path = self.trusted / name
                contents = path.read_text()
                self.write(self.release / name, contents)
                path.unlink()
                result = self.invoke(Operation.ONLINE)
                self.assertEqual((result.returncode, result.stdout), (1, "closed"))
                self.write(path, contents)
        transport = self.provider.with_name("ingress-transport.mjs")
        self.write(transport.with_suffix(".js"), "export {};")
        original = transport.read_text()
        for specifier in ("node:async_hooks", "node:stream", "node:timers", "./ingress-transport.js"):
            with self.subTest(specifier=specifier):
                self.write(transport, f"import {specifier!r};\n" + original)
                result = self.invoke(Operation.ONLINE)
                self.assertEqual((result.returncode, result.stdout), (1, "closed"))


class RecoveryHost(ReleaseFixture):
    initial_phase = "recording"

    def protected_lock(self):
        self.lock = self.write("owner.lock", "", 0o440)
        self.enterContext(patch.object(self.guard, "MUTATION_PATH", str(self.lock)))
        self.enterContext(patch.object(self.host, "geteuid", return_value=0))
        original = self.host.fstat

        def checked(fd):
            info = original(fd)
            if os.path.samestat(info, self.lock.stat()):
                values = list(info)
                values[5] = 901
                return os.stat_result(values, {"st_ctime_ns": info.st_ctime_ns, "st_mtime_ns": info.st_mtime_ns})
            return info

        self.enterContext(patch.object(self.host, "fstat", checked))

    def setUp(self):
        super().setUp()
        self.copy_modules(self.trusted, "deploy/scripts", (
            "ingress-runtime-host", "ingress-reload-store", "ingress-reload", "server-setup-units"))
        self.copy_modules(self.trusted, "packages/server-setup-core/src", ("ingress-management",))
        inject = Path(__file__).with_name("fixtures") / "ingress-stopped-host.mjs"
        self.write(inject.name, inject.read_text())
        self.initial_injection()
        self.install(json.loads(os.environ["FIXTURE_INSTALLATION"]))

    def inject_stopped(self):
        self.write(self.before, "import {injectStoppedHost} from './ingress-stopped-host.mjs';\n" +
                   RELEASE_INJECT + "\ninjectStoppedHost();\n")

    initial_injection = inject_stopped

    def install(self, installation):
        self.installation = installation
        self.snapshot = installation["journal"]
        self.settings = self.root / "host/etc/latex-renderer"
        self.journal = self.settings / "installation-transaction/ingress-reload.json"
        self.nginx = self.settings / "ingress-nginx.conf"
        self.record = self.settings / "ingress-management.json"
        for path, contents in installation["files"].items():
            if contents is None:
                (self.root / ("host" + path)).unlink(missing_ok=True)
                continue
            mode = 0o644 if path.startswith("/etc/systemd/") else 0o600 if path.endswith("management.json") else 0o640
            self.write("host" + path, contents, mode)
        self.save(self.initial_phase)

    @staticmethod
    def encode(value):
        return json.dumps(value, ensure_ascii=False, separators=(",", ":"))

    def save(self, phase):
        journal = dict(self.snapshot, phase=phase)
        digest = hashlib.sha256(self.encode(journal).encode()).hexdigest()
        self.write(self.journal, self.encode(dict(journal=journal, sha256=digest)) + "\n", 0o600)

    def state(self):
        return {path: path.read_bytes() for path in self.settings.rglob("*") if path.is_file()}


class StoppedHost(RecoveryHost):
    def setUp(self):
        super().setUp()
        # LiveHost already gets this module through copy_online.
        self.copy_modules(self.trusted, "packages/server-setup-core/src", ("idle-review",))

    def stopped(self, fault="", status=0):
        result = self.invoke(Operation.STOPPED, fault)
        self.assertEqual(result.returncode, status, result.stdout)
        self.assertNotIn("private fixture contents", result.stdout + result.stderr)
        events = result.stdout.split()
        self.assertNotIn("unexpected", events)
        self.assertNotIn("fallback", events)
        self.assertEqual(events.count("open"), 1)
        self.assertEqual(events.count("closed"), 1)
        self.assertEqual(events[-1], "closed")
        return events

    def test_rejects_other_operations_and_unsafe_hosts_before_open(self):
        for operation, fault in ((Operation.ONLINE, ""), (Operation.APPLY, ""),
                                 (Operation.STOPPED, "nonroot"), (Operation.STOPPED, "unsafe-lock")):
            with self.subTest(operation=operation, fault=fault):
                result = self.invoke(operation, fault)
                self.assertEqual((result.returncode, result.stdout), (1, ""))

    def test_fresh_flock_and_cleanup_on_failures(self):
        for fault in ("swapped", "inherited", "busy", "spawn", "reopen", "unlocked", "lost", "hidepid"):
            with self.subTest(fault=fault):
                before = self.state()
                events = self.stopped(fault, 1)
                self.assertEqual(events.count("flock"), int(fault not in ("swapped", "inherited")))
                self.assertNotIn("group", events)
                self.assertEqual(before, self.state())
        self.entry.with_name("ingress-installation.mjs").unlink()
        self.assertEqual(self.stopped(status=1), ["open", "flock", "closed"])

    def test_conflicting_transactions_and_unsafe_evidence_are_preserved(self):
        for fault in ("pending", "resume", "auth", "uncertain", "setup", "staging", "public-root",
                      "active", "control", "gid"):
            with self.subTest(fault=fault):
                before = self.state()
                events = self.stopped(fault, 1)
                self.assertNotIn("journal", events)
                self.assertEqual(before, self.state())
        for path, value in (
                (self.record, self.encode(dict(json.loads(self.record.read_text()), disabledId="d"*64)) + "\n"),
                (self.record, "private fixture contents"), (self.nginx, "manual edit"),
                (self.journal, "private fixture contents")):
            with self.subTest(path=path.name):
                original = path.read_text()
                path.write_text(value)
                before = self.state()
                self.stopped(status=1)
                self.assertEqual(before, self.state())
                path.write_text(original)
        self.record.unlink()
        self.stopped(status=1)
        self.assertFalse(self.record.exists())

    def test_committed_and_idle_never_publish(self):
        self.save("committed")
        before = self.state()
        self.assertEqual(self.stopped(), "open flock auth group group unit group unit closed".split())
        self.assertEqual(before, self.state())
        self.journal.unlink()
        self.assertEqual(self.stopped(), "open flock auth group closed".split())
        self.stopped("close", 1)

    def test_new_setup_conflict_blocks_the_staged_rename(self):
        before = self.state()
        self.assertEqual(self.stopped("late-setup", 1)[-3:], ["conflict", "discarded", "closed"])
        self.assertEqual(before, self.state())

    def test_host_lends_only_the_bound_descriptor_and_stopped_store(self):
        self.save("committed")
        self.entry.rename(self.entry.with_name("transaction.mjs"))
        self.write(self.entry, """
import assert from "node:assert/strict";
import {createIngressReload as create} from "./transaction.mjs";
export {ingressCommandRunner} from "./transaction.mjs";
export function createIngressReload(veto, io, fd) {
  assert.equal(fd, 17);
  assert.equal(veto(), undefined);
  for (const key of ["installationStore", "transport", "checkIngressCandidate", "checkLanBridge"])
    assert.equal(io[key], undefined);
  let access;
  const transaction = create(veto, {
    ...io,
    async acquireMutationLock() {
      const loan = await io.acquireMutationLock();
      assert.equal(loan.fd, fd);
      await assert.rejects(io.acquireMutationLock());
      await assert.rejects(io.openHostMutationLockForPath("/tmp", 0));
      await assert.rejects(io.openHostMutationLockForPath("/run/latex-renderer-mutation", 1));
      return loan;
    },
    openStoppedRecovery(gid) {
      assert.throws(() => io.openStoppedRecovery(gid + 1));
      access = io.openStoppedRecovery(gid);
      assert.throws(() => io.openStoppedRecovery(gid));
      const {store, read} = access;
      return {read, store: {...store, async journal() {
        const current = await store.journal();
        assert.equal(veto(), false);
        await assert.rejects(read({path:"/etc/latex-renderer/renderer.env", gid, mode:0o600, maximum:131072}));
        await assert.rejects(read({path:"/etc/latex-renderer/update-manager.env", gid:0, mode:0o600, maximum:4096}));
        await assert.rejects(store.saveJournal({...current, phase:"restoring"}));
        await assert.rejects(store.clear());
        return current;
      }}};
    },
  }, fd);
  return {async recover(stopped) {
    assert.equal(stopped, true);
    const result = await transaction.recover(stopped);
    assert.equal(result, "pending-health");
    assert.throws(veto);
    await assert.rejects(access.store.journal());
    await assert.rejects(access.read({path:"/etc/latex-renderer/renderer.env"}));
    return result;
  }};
}
""")
        self.stopped()

    def test_unsafe_staging_and_changed_installed_files_veto_recovery(self):
        temp = self.journal.with_name(self.journal.name + ".server-setup-tmp")
        temp.symlink_to(self.record)
        self.stopped(status=1)
        self.assertTrue(temp.is_symlink())
        temp.unlink()
        for path, mode in ((self.record, 0o644), (self.nginx, 0o660), (self.journal, 0o640)):
            with self.subTest(path=path.name):
                original = path.stat().st_mode & 0o7777
                path.chmod(mode)
                before = self.state()
                self.stopped(status=1)
                self.assertEqual(before, self.state())
                path.chmod(original)

    def test_interrupted_rollback_resumes_under_a_new_lock(self):
        before = self.snapshot["before"]
        first = self.stopped("interrupted", 1)
        self.assertEqual(first.count("record"), 1)
        self.assertEqual(json.loads(self.journal.read_text())["journal"]["phase"], "restoring-record")
        self.assertEqual(self.record.read_text(), before["ingressManagement"])
        self.assertEqual(self.nginx.read_text(), self.snapshot["after"]["nginx"])
        retry = self.stopped()
        self.assertEqual([event for event in retry if event in ("flock", "journal", "record", "nginx", "synced")],
                         ["flock", "journal", "synced", "nginx", "synced"])
        self.assertEqual(self.nginx.read_text(), before["nginx"])
        self.assertEqual(self.record.read_text(), before["ingressManagement"])
        self.assertEqual(json.loads(self.journal.read_text())["journal"]["phase"], "restoring")
        self.assertFalse(list(self.settings.rglob("*.server-setup-tmp")))
        saved = self.state()
        self.stopped()
        self.assertEqual(self.state(), saved)

    def test_only_unpublished_intent_is_cleared(self):
        self.save("prepared")
        self.nginx.write_text(self.snapshot["before"]["nginx"])
        self.record.write_text(self.snapshot["before"]["ingressManagement"])
        self.assertEqual(self.stopped()[-3:], ["cleared", "synced", "closed"])
        self.assertFalse(self.journal.exists())


class LiveHost(RecoveryHost):
    operation = Operation.ONLINE
    initial_phase = "committed"

    def setUp(self):
        super().setUp()
        self.copy_modules(self.trusted, "deploy/scripts", ("ingress-runtime-online",))
        self.copy_online(automatic=True)
        for name in ("ingress-online-host", "ingress-online-verification"):
            fixture = Path(__file__).with_name("fixtures") / (name + ".mjs")
            self.write(fixture.name, fixture.read_text())
        unit = "latex-renderer-lan-https.service"
        self.front = self.release / "deploy/systemd" / unit
        self.write(self.front, (scripts.parent / "systemd" / unit).read_text())
        self.write("host/etc/systemd/system/" + unit, self.front.read_text())
        self.lan = self.release / "deploy/lan-https"
        self.manifest = self.lan / "binaries.json"
        binaries = {}
        for arch, machine in (("amd64", 62), ("arm64", 183)):
            name = "bin/lan-https-linux-" + arch
            # Only an ELF identification header, never launched.
            data = b"\x7fELF\x02\x01" + bytes(12) + machine.to_bytes(2, "little")
            self.write(self.lan / name, "", 0o755).write_bytes(data)
            binaries[arch] = dict(path=name, bytes=len(data), sha256=hashlib.sha256(data).hexdigest())
        self.write(self.manifest, self.encode(dict(format=1, version="1.0.0", commit="a"*40, binaries=binaries)))

    def inject_online(self):
        self.write(self.before, "import {injectOnlineHost} from './ingress-online-host.mjs';\n" +
                   RELEASE_INJECT + "\ninjectOnlineHost(properties);\n")

    initial_injection = inject_online

    def custom(self):
        self.install(json.loads(os.environ["FIXTURE_CUSTOM_INSTALLATION"]))
        for name in ("cert.pem", "key.pem"):
            source = Path(os.environ["FIXTURE_TLS_DIRECTORY"]) / name
            self.write(self.settings / "secrets" / ("https-" + name), source.read_text(), 0o440)
        # Custom recovery must not load any front verifier or binary.
        self.provider.with_name("ingress-lan-bridge.mjs").unlink()
        self.provider.parent.parent.joinpath("lan-https/binary.mjs").unlink()
        self.manifest.unlink()
        self.front.unlink()

    def online(self, fault="", status=0, change=None):
        def inject(env):
            phase = json.loads(self.journal.read_text())["journal"]["phase"] if self.journal.exists() else None
            installation = dict(self.installation, journal=dict(self.snapshot, phase=phase))
            env.update(FAULT=fault, FIXTURE_INSTALLATION=self.encode(installation))
            if change:
                change()
        result = self.launch(self.operation, change=inject)
        self.assertEqual(result.returncode, status, result.stdout)
        self.assertFalse(result.stderr, "Unexpected preload diagnostics")
        for secret in ("private fixture contents", "BEGIN ", "PRIVATE KEY", "DATABASE_PATH"):
            self.assertNotIn(secret, result.stdout)
        events = result.stdout.split()
        self.assertNotIn("unexpected", events)
        self.assertNotIn("fallback", events)
        self.assertEqual(events[:2], ["open", "flock"])
        self.assertEqual(events.count("flock"), 1)
        self.assertEqual(events.count("closed"), 1)
        self.assertEqual(events[-1], "closed")
        return events

    def refused(self, fault="", change=None):
        before = self.state()
        events = self.online(fault, 1, change)
        self.assertNotIn("reload", events)
        self.assertNotIn("cleared", events)
        self.assertTrue(before == self.state(), "Changed protected installation")
        return events

class OnlineHost(LiveHost):
    def test_committed_lan_uses_selected_release_front_and_backend(self):
        events = self.online()
        self.assertEqual([e for e in events if e in ("front", "lan", "route", "reload", "cleared")],
                         ["front", "lan", "lan"] + ["route"] * 4 + ["cleared"])
        self.assertFalse(self.journal.exists())
        self.assertEqual(self.online(), ["open", "flock", "auth", "group", "closed"])

    def test_custom_mixed_generation_finishes_recording_without_lan(self):
        self.custom()
        self.record.write_text(self.snapshot["before"]["ingressManagement"])
        self.save("reloading")
        events = self.online()
        self.assertEqual([e for e in events if e in ("front", "lan", "route", "reload", "journal", "record", "cleared")],
                         ["route"] * 4 + ["journal", "record", "journal", "cleared"])
        self.assertEqual(self.record.read_text(), self.snapshot["after"]["ingressManagement"])
        self.assertFalse(self.journal.exists())

    def test_online_vetoes_and_lock_cleanup(self):
        for fault in ("busy", "unlocked", "lost", "hidepid", "pending", "resume", "auth", "uncertain",
                      "setup", "staging", "gid", "uid", "control", "invocation", "invisible", "interface", "duplicate"):
            with self.subTest(fault=fault):
                events = self.refused(fault)
                self.assertFalse(set(events).intersection(("route", "lan", "front")))
        self.record.write_text(self.encode(dict(json.loads(self.record.read_text()), disabledId="d"*64))+"\n")
        self.assertNotIn("unit", self.refused())

    def test_review_conflict_and_replaced_shipped_unit(self):
        def replace():
            # Identical bytes on another inode are not the selected file.
            self.front.rename(self.root / "other.service")
            self.write(self.front, (self.root / "other.service").read_text())
        self.assertNotIn("lan", self.refused(change=replace))
        custom = json.loads(os.environ["FIXTURE_CUSTOM_INSTALLATION"])
        self.install(dict(custom, journal=self.snapshot))
        self.assertNotIn("group", self.refused())

    def test_journal_cannot_be_substituted_between_selection_and_dispatch(self):
        # Both encodings are valid for the installed pair. A newly opened
        # store would accept the substituted phase and finish recording.
        self.save("recording")
        swapped = self.journal.read_text()
        self.save("committed")
        self.write(self.entry, """
import {writeFileSync} from 'node:fs';
import {URL} from 'node:url';
writeFileSync(new URL('../../../../host/etc/latex-renderer/installation-transaction/ingress-reload.json',
  import.meta.url), """ + json.dumps(swapped) + ");\n" + self.entry.read_text())
        events = self.online(status=1)
        self.assertNotIn("unit", events)
        self.assertEqual(self.journal.read_text(), swapped)

    def test_late_setup_conflict_keeps_mixed_pair_and_journal(self):
        self.custom()
        self.record.write_text(self.snapshot["before"]["ingressManagement"])
        self.save("reloading")
        events = self.refused("late-setup")
        self.assertEqual(events.count("route"), 4)
        self.assertIn("conflict", events)

    def test_automatic_requires_exact_executable_and_live_startup_witness(self):
        for fault in ("not-proc", "other-release", "other-inode", "front-restart", "startup", "lan-peer",
                      "tls", "denial"):
            with self.subTest(fault=fault):
                events = self.refused(fault)
                self.assertIn("front", events)
                self.assertNotIn("route", events)
        manifest = json.loads(self.manifest.read_text())
        for value in manifest["binaries"].values():
            value["sha256"] = "0"*64
        self.manifest.write_text(self.encode(manifest))
        self.assertNotIn("lan", self.refused())

    def test_custom_refuses_uncertain_routes_or_changed_key(self):
        self.custom()
        for fault in ("accepted-socket-owner", "changed-worker", "tls", "marker", "forwarded", "echo"):
            with self.subTest(fault=fault):
                events = self.refused(fault)
                self.assertIn("route", events)
                if fault == "accepted-socket-owner":
                    self.assertEqual(events[-3:], ["route", fault, "closed"])
        key = self.settings / "secrets/https-key.pem"
        self.write(key.with_name("https-key.new"), "private fixture contents", 0o440).replace(key)
        self.assertNotIn("route", self.refused())

    def test_only_guarded_rollback_reload_and_witnessed_handoff(self):
        self.custom()
        self.save("restoring")
        self.record.write_text(self.snapshot["before"]["ingressManagement"])
        self.nginx.write_text(self.snapshot["before"]["nginx"])
        self.refused("mount")
        events = self.online()
        self.assertEqual([e for e in events if e in ("journal", "reload", "route", "cleared")],
                         ["journal", "reload"] + ["route"] * 4 + ["cleared"])

    def test_failed_signal_keeps_durable_rollback_intent(self):
        self.custom()
        self.save("restoring")
        self.record.write_text(self.snapshot["before"]["ingressManagement"])
        self.nginx.write_text(self.snapshot["before"]["nginx"])
        events = self.online("failed-reload", 1)
        self.assertEqual(events.count("reload"), 1)
        self.assertNotIn("route", events)
        self.assertEqual(json.loads(self.journal.read_text())["journal"]["phase"], "rollback-reloading")

    def test_online_lends_no_candidate_or_unbound_transport_and_revokes_on_return(self):
        self.entry.rename(self.entry.with_name("transaction.mjs"))
        self.write(self.entry, """
import assert from "node:assert/strict";
import cp from "node:child_process";
import {createIngressReload as create, ingressCommandRunner as runner} from "./transaction.mjs";
let retained;
export function ingressCommandRunner(exec) {
  retained = runner(exec);
  return retained;
}
export function createIngressReload(veto, io, fd) {
  assert.equal(fd, 17);
  for (const name of ["installationStore", "openStoppedRecovery", "checkIngressCandidate"])
    assert.equal(io[name], undefined);
  for (const name of ["connect", "tlsConnect", "request"])
    assert.equal(io.transport[name], undefined);
  assert.throws(() => cp.spawn("/usr/bin/setpriv", [], {}));
  assert.throws(() => cp.execFileSync("/usr/bin/systemctl", ["reload", "latex-renderer-ingress.service"], {}));
  assert.throws(() => retained("/usr/bin/systemctl", ["reload", "latex-renderer-ingress.service"], {timeout:1000}));
  let saved;
  const tx = create(veto, {...io, openOnlineRecovery(gid) {
    assert.throws(() => io.openOnlineRecovery(gid+1));
    saved = io.openOnlineRecovery(gid);
    assert.throws(() => io.openOnlineRecovery(gid));
    assert.throws(() => io.transport.proc.readFileSync("/etc/passwd", "utf8"));
    assert.throws(() => io.run("/usr/bin/systemctl", ["reload","latex-renderer-ingress.service"], {timeout:1000}));
    return saved;
  }}, fd);
  return {async recover(stopped) {
    assert.equal(stopped, false);
    const result = await tx.recover(false);
    assert.equal(result, "committed");
    await assert.rejects(saved.store.journal());
    assert.throws(io.transport.interfaces);
    assert.throws(() => io.checkLanBridge({}));
    return result;
  }};
}
""")
        self.online()


class ApplyFixture(LiveHost):
    operation = Operation.APPLY

    def setUp(self):
        super().setUp()
        self.copy_modules(self.trusted, "deploy/scripts", (
            "ingress-runtime-apply", "ingress-installation", "ingress-candidate-probe"))
        fixture = Path(__file__).with_name("fixtures") / "ingress-apply-host.mjs"
        self.write(fixture.name, fixture.read_text())

    def inject_apply(self):
        self.write(self.before, "import {injectApplyHost} from './ingress-apply-host.mjs';\n" +
                   RELEASE_INJECT + "\ninjectApplyHost(properties);\n")

    initial_injection = inject_apply

    def managed(self, automatic=False):
        if not automatic:
            self.custom()
        self.journal.unlink()
        self.nginx.write_text(self.snapshot["before"]["nginx"])
        self.record.write_text(self.snapshot["before"]["ingressManagement"])

    def committed(self):
        events = self.online()
        expected = ["prepared", "journal", "mkdir", "syntax", "server", "probe", "term", "cleanup",
                    "publishing", "journal", "nginx", "reloading", "journal", "forward"] + ["route"] * 4 + [
                        "recording", "journal", "record", "committed", "journal", "cleared"]
        self.assertEqual([e for e in events if e in set(expected) | {"reload"}], expected)
        self.assertFalse(self.journal.exists())
        self.assertEqual(self.nginx.read_text(), self.snapshot["after"]["nginx"])
        self.assertEqual(self.record.read_text(), self.snapshot["after"]["ingressManagement"])
        return events

class PackagedFixture(ApplyFixture):
    """Use the APT payload as shipped, including its Python snapshot loader."""

    def copy_modules(self, root, directory, names):
        # Only the independent release fixture may copy from the checkout.
        if root != self.trusted:
            super().copy_modules(root, directory, names)

    def setUp(self):
        super().setUp()
        shutil.copytree(os.environ["FIXTURE_APT_SERVER"], self.trusted, symlinks=True)
        spec = importlib.util.spec_from_file_location("packaged_guard", self.provider.with_name("privileged-runtime.py"))
        self.guard = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.guard)
        self.guard.os = self.host
        self.guard.APP = str(self.root)
        self.guard.SERVER = str(self.trusted)
        self.operation = self.guard.IngressOperation.APPLY


class PackagedHost(PackagedFixture):
    def test_stopped_uses_only_unit_checks(self):
        self.inject_stopped()
        self.operation = self.guard.IngressOperation.STOPPED
        before = self.state()
        self.assertEqual(self.online(), "open flock auth group group unit group unit closed".split())
        self.assertEqual(before, self.state())

    def test_online_checks_selected_front_without_candidate(self):
        self.inject_online()
        self.operation = self.guard.IngressOperation.ONLINE
        events = self.online()
        self.assertEqual([e for e in events if e in ("front", "lan", "route", "reload", "mkdir", "cleared")],
                         ["front", "lan", "lan"] + ["route"] * 4 + ["cleared"])
        self.assertFalse(self.journal.exists())

    def test_apply_checks_candidate_and_selected_front(self):
        self.managed(automatic=True)
        self.assertNotIn("journal", self.refused("setup"))
        events = self.committed()
        self.assertEqual(events.count("lan"), 4)

    def test_pending_setup_intent_stops_at_metadata_even_with_release_verifier(self):
        verifier = self.entry.with_name("public-address-return-store.mjs")
        self.assertFalse(self.provider.with_name(verifier.name).exists())
        self.write(verifier, """
import {writeSync} from 'node:fs';
writeSync(1, 'verifier ');
export async function verifyInstallationReturn() { writeSync(1, 'verified '); }
""")
        setup = self.write(self.journal.with_name("journal.json"), os.environ["FIXTURE_SETUP_JOURNAL"], 0o600)
        original = setup.stat()
        operations = self.guard.IngressOperation
        for operation in (operations.STOPPED, operations.ONLINE, operations.APPLY):
            with self.subTest(operation=operation):
                self.operation = operation
                if operation is operations.STOPPED:
                    self.inject_stopped()
                elif operation is operations.ONLINE:
                    self.inject_online()
                else:
                    self.managed(automatic=True)
                    self.inject_apply()
                expected = ["open", "flock", "auth"]
                if operation is operations.STOPPED:
                    expected.append("group")
                self.assertEqual(self.refused("setup-intent"), expected + ["setup-stat", "closed"])
                self.assertTrue(os.path.samestat(original, setup.stat()))
                self.assertEqual(original.st_ctime_ns, setup.stat().st_ctime_ns)

        # The verifier is importable from the selected release. An explicit
        # attempt to import that very same URL in the host phase must fail.
        self.inject_stopped()
        link = f"import {verifier.as_uri()!r};\n"
        self.write(self.entry, link + self.entry.read_text())
        result = self.invoke(operations.STOPPED, "setup-intent")
        self.assertEqual((result.returncode, result.stdout.split()),
                         (1, "open flock verifier auth group setup-stat closed".split()))
        self.write(self.provider, link + self.provider.read_text())
        result = self.invoke(operations.STOPPED, "setup-intent")
        self.assertEqual((result.returncode, result.stdout, result.stderr), (1, "", ""))

    def test_missing_host_imports_cannot_use_selected_release(self):
        self.inject_stopped()
        store = self.provider.with_name("ingress-reload-store.mjs")
        self.assertTrue(self.entry.with_name(store.name).is_file())
        store.unlink()
        before = self.state()
        result = self.invoke(self.guard.IngressOperation.STOPPED)
        self.assertEqual((result.returncode, result.stdout), (1, ""))
        self.assertEqual(before, self.state())

    def test_missing_host_socket_evidence_cannot_use_selected_release(self):
        self.inject_stopped()
        evidence = self.provider.with_name("ingress-socket-evidence.mjs")
        self.assertTrue(self.entry.with_name(evidence.name).is_file())
        evidence.unlink()
        before = self.state()
        result = self.invoke(self.guard.IngressOperation.STOPPED)
        self.assertEqual((result.returncode, result.stdout), (1, ""))
        self.assertEqual(before, self.state())

    def refuse_missing_import(self, path):
        module = self.trusted / path
        self.write(self.release / path, module.read_text())
        module.unlink()
        events = self.refused()
        self.assertFalse(set(events).intersection(("journal", "mkdir", "route", "forward")))

    def test_missing_candidate_probe_closes_before_publication(self):
        self.managed(automatic=True)
        self.refuse_missing_import("deploy/scripts/ingress-candidate-probe.mjs")

    def test_missing_lan_reader_closes_before_verification(self):
        self.inject_online()
        self.operation = self.guard.IngressOperation.ONLINE
        self.refuse_missing_import("deploy/lan-https/binary.mjs")

    def test_release_import_cannot_use_packaged_copy(self):
        self.inject_stopped()
        self.operation = self.guard.IngressOperation.STOPPED
        self.entry.with_name("ingress-reload.mjs").unlink()
        self.assertTrue(self.provider.with_name("ingress-reload.mjs").is_file())
        self.assertEqual(self.refused(), ["open", "flock", "closed"])

    def test_substitution_after_snapshot_prevents_dispatch(self):
        before = self.state()
        for path, same_bytes in (("packages/shared/src/standalone-probe.mjs", True),
                                 ("deploy/scripts/ingress-runtime-apply.mjs", False)):
            with self.subTest(path=path):
                module = self.trusted / path

                def substitute(env):
                    env.update(FAULT="", FIXTURE_INSTALLATION=os.environ["FIXTURE_INSTALLATION"])
                    if same_bytes:
                        old = module.rename(self.root / "original")
                        self.write(module, old.read_text())
                    else:
                        module.write_text(module.read_text() + "\n// changed\n")

                result = self.launch(self.operation, change=substitute)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout, "")
                self.assertIn("identity changed" if same_bytes else "module changed", result.stderr)
                self.assertEqual(before, self.state())


class BootHost(PackagedFixture):
    """Run the packaged dispatch and preload against a distinct selected release."""

    initial_injection = RecoveryHost.inject_stopped

    def setUp(self):
        super().setUp()
        self.protected_lock()
        self.guard.BOOT_SETTINGS = str(self.settings)
        self.guard._BOOT_UNITS = str(self.root / "systemd")
        for suffix in ("service", "timer"):
            name = "latex-renderer-ingress-completion." + suffix
            contents = (scripts.parent / "systemd" / name).read_text()
            self.write(self.release / "deploy/systemd" / name, contents)
            self.write("systemd/" + name, contents)
        self.guard.RESTORE_STATE = str(self.root / "restore")
        self.mount = SimpleNamespace(f_fsid=8321)
        self.enterContext(patch.object(self.host, "fstatvfs", return_value=self.mount))
        self.journal.parent.chmod(0o700)
        self.compatible_release(self.release)
        self.current = self.root / "current"
        self.current.symlink_to(self.release)
        self.boot = self.write("updater/host-mutation-v1/host-mutation-boot.mjs")
        self.confirmed = self.write("host-runtime/node-24.20.0-corepack-0.34.6/bin/node", "confirmed", 0o755)
        active = self.write("host-runtime/node-24.21.0-corepack-0.34.6/bin/node", "pending", 0o755)
        for name, node in (("active", active), ("confirmed", self.confirmed)):
            (self.root / "host-runtime" / name).symlink_to(node.parents[1].name)
        self.enterContext(patch.dict(os.environ, INGRESS_OPERATION="apply",
                                     LATEX_RENDERER_RECOVERY_RELEASE=str(self.root / "releases/other"),
                                     LATEX_RENDERER_TOOL_GENERATION=""))
        self.enterContext(patch.object(self.host, "fchdir"))
        self.enterContext(patch.object(self.guard, "active_node", side_effect=AssertionError("Reselected Node")))

    def start(self, fault="", *, refused=False, ordinary=False, change=None, complete=False, expired=False):
        if complete:
            self.inject_online()
        else:
            self.inject_stopped()
        trace = self.write("trace")
        diagnostics = self.write("diagnostics")
        parent = os.getpid()
        launched = []
        nested = self.guard._run_nested_ingress

        def admit(pins, operation, release, **options):
            expected = self.guard.IngressOperation.ONLINE if complete else self.guard.IngressOperation.STOPPED
            self.assertIs(operation, expected)
            self.assertEqual(release, str(self.release))
            self.assertEqual(set(pins.locks), {release, str(self.confirmed.parents[1])})
            with self.lock.open("rb") as other, self.assertRaises(BlockingIOError):
                fcntl.flock(other, fcntl.LOCK_SH | fcntl.LOCK_NB)
            if change:
                change()
            return nested(pins, operation, release, **options)

        def execute(fd, argv, env):
            self.assertEqual(os.pread(fd, 9, 0), b"confirmed")
            if os.getpid() == parent:
                self.assertTrue(ordinary, "Fell through to ordinary recovery")
                launched.append(argv[-3:])
                return
            self.assertEqual(argv[-1], "--eval=process.exitCode=1")
            self.assertNotIn("LATEX_RENDERER_GENERATION_FDS", env)
            self.assertNotIn("LATEX_RENDERER_ADMISSION_FDS", env)
            with trace.open("wb") as output, diagnostics.open("wb") as errors:
                os.dup2(output.fileno(), 1)
                os.dup2(errors.fileno(), 2)
            os.write(1, b"exec ")
            if fault == "changed-unit":
                unit = self.release / "deploy/systemd/latex-renderer-ingress.service"
                self.write("replacement", unit.read_text()).replace(unit)
            if fault == "late-staging":
                self.write(str(self.journal) + ".server-setup-tmp", "private staged journal", 0o600)
            if fault == "late-confirmed":
                self.write("other-node", "confirmed", 0o755).replace(self.confirmed)
            if fault == "late-journal":
                self.write("other-journal", self.journal.read_text(), 0o600).replace(self.journal)
            installation = self.installation
            if complete:
                restored = self.nginx.read_text() == self.snapshot["before"]["nginx"]
                installation = dict(installation, journal=dict(
                    self.snapshot, phase="restoring" if restored else "committed"))
            env.update(FIXTURE_LOAN=str(self.lock), FAULT=fault, FIXTURE_INSTALLATION=self.encode(installation),
                       INGRESS_OPERATION="apply")
            node = os.environ["FIXTURE_NODE"]
            os.execve(node, [node, "--import=" + self.before.as_uri(), *argv[1:], "--", "--recover-online"], env)

        with patch.object(self.guard, "_run_nested_ingress", admit), patch.object(self.host, "execve", execute):
            if ordinary:
                self.guard.main(["host-boot", "auth"])
            else:
                # Sibling owners cannot share the stopped process's Python
                # state or descriptors. Each launches the real packaged preload.
                pid = os.fork()
                if pid == 0:
                    try:
                        if complete:
                            with patch.object(self.guard, "_completion_owner", return_value=True):
                                if expired:
                                    with patch.object(self.guard.sys, "stderr") as errors:
                                        try:
                                            self.guard.cli(["ingress-post-start"])
                                        except SystemExit as exit_status:
                                            message = str(errors.write.call_args_list)
                                            self.assertIn("expired or changed", message)
                                            self.assertNotIn("PRIVATE", message)
                                            os._exit(exit_status.code)
                                    os._exit(2)
                                self.guard.main(["ingress-post-start"])
                        else:
                            self.guard.main(["host-boot", "auth"])
                    except (OSError, ValueError):
                        os._exit(1)
                    except BaseException:
                        os._exit(2)
                    os._exit(0)
                _, status = os.waitpid(pid, 0)
                self.assertEqual(os.waitstatus_to_exitcode(status), 78 if expired else int(refused),
                                 "Unexpected boot owner exit")
        if ordinary:
            self.assertEqual(launched, [[str(self.boot), "auth", str(self.release)]])
        else:
            with self.lock.open("rb") as other:
                fcntl.flock(other, fcntl.LOCK_EX | fcntl.LOCK_NB)
        self.assertFalse(diagnostics.read_bytes(), "Unexpected boot diagnostics")
        events = trace.read_text().split()
        self.assertFalse(set(events).intersection(("forward", "mkdir", "flock", "open", "fallback", "unexpected",
                                                   "PRIVATE", "BEGIN", "DATABASE_PATH", "private")))
        if complete:
            self.assertFalse(set(events).intersection(("nginx", "record", "syntax", "server", "probe")))
        else:
            self.assertFalse(set(events).intersection(("route", "lan", "reload")))
        return events

    def test_boot_restores_before_start_and_keeps_the_decision_across_interruptions(self):
        self.save("recording")
        self.assertIn("record", self.start("interrupted", refused=True))
        self.assertEqual(json.loads(self.journal.read_text())["journal"]["phase"], "restoring-record")
        self.assertEqual(self.record.read_text(), self.snapshot["before"]["ingressManagement"])
        self.assertEqual(self.nginx.read_text(), self.snapshot["after"]["nginx"])
        events = self.start()
        self.assertLess(events.index("unit"), events.index("nginx"))
        self.assertEqual(events[-1], "returned")
        self.assertEqual(self.nginx.read_text(), self.snapshot["before"]["nginx"])
        self.assertEqual(json.loads(self.journal.read_text())["journal"]["phase"], "restoring")
        restored = self.state()
        # Both restore's initial inspection and rollbackReload's final
        # check require two identical stopped-state samples.
        self.assertEqual(self.start(), "exec auth group group unit group unit group unit group unit synced returned".split())
        self.assertEqual(self.state(), restored)

    def test_boot_keeps_commit_and_only_clears_unpublished_intent(self):
        before = self.state()
        self.assertEqual(self.start(), "exec auth group group unit group unit journal synced returned".split())
        legacy = json.loads(before.pop(self.journal))
        current = json.loads(self.journal.read_text())
        continuity = current.pop("continuity")
        self.assertEqual(current, legacy)
        self.assertEqual(list(continuity), ["version", "decision", "proof"])
        self.assertEqual(continuity["version"], 1)
        self.assertEqual(continuity["decision"], "committed")
        self.assertRegex(continuity["proof"], r"^[a-f0-9]{64}$")
        self.assertEqual(self.state(), {**before, self.journal: self.journal.read_bytes()})
        self.save("prepared")
        self.nginx.write_text(self.snapshot["before"]["nginx"])
        self.record.write_text(self.snapshot["before"]["ingressManagement"])
        self.assertIn("cleared", self.start())
        self.assertFalse(self.journal.exists())

    def test_post_start_commit_verifies_selected_lan_and_routes_before_clear(self):
        self.start()
        before = self.state()
        events = self.start(complete=True)
        self.assertEqual([e for e in events if e in ("front", "lan", "route", "reload", "cleared", "returned")],
                         ["front", "lan", "lan"] + ["route"] * 4 + ["cleared", "returned"])
        del before[self.journal]
        self.assertEqual(self.state(), before)
        self.assertEqual(self.start(complete=True), [])

    def test_post_start_rollback_checks_the_restored_pair_then_signals_once(self):
        self.custom()
        self.save("recording")
        self.start()
        before = self.state()
        events = self.start(complete=True)
        self.assertEqual([e for e in events if e in ("journal", "reload", "route", "cleared", "returned")],
                         ["journal", "reload"] + ["route"] * 4 + ["cleared", "returned"])
        del before[self.journal]
        self.assertTrue(self.state() == before, "Changed protected installation")

    def test_interrupted_post_start_preserves_signal_intent_and_invalidates_old_receipt(self):
        self.custom()
        self.save("recording")
        self.start()
        events = self.start("failed-reload", complete=True, refused=True)
        self.assertEqual([e for e in events if e in ("journal", "reload", "route", "cleared", "returned")],
                         ["journal", "reload", "returned"])
        saved = self.state()
        self.assertEqual(json.loads(saved[self.journal])["journal"]["phase"], "rollback-reloading")
        self.assertNotIn("unit", self.start(complete=True, refused=True))
        self.assertTrue(self.state() == saved, "Changed protected installation")
        self.assertIn("returned", self.start())
        self.assertEqual(json.loads(self.journal.read_text())["continuity"]["decision"], "restored")
        events = self.start("next-boot", complete=True)
        self.assertEqual([e for e in events if e in ("journal", "reload", "route", "cleared")],
                         ["journal", "reload"] + ["route"] * 4 + ["cleared"])

    def test_post_start_cannot_discard_a_commit_without_probing(self):
        self.entry.rename(self.entry.with_name("transaction.mjs"))
        self.write(self.entry, """
import {createIngressReload as create} from "./transaction.mjs";
export {ingressCommandRunner} from "./transaction.mjs";
export function createIngressReload(veto, io, fd) {
  if (io.openStoppedRecovery) return create(veto, io, fd);
  return {async recover() {
    const lock = await io.acquireMutationLock();
    try {
      const {store} = io.openOnlineRecovery(901);
      await store.journal();
      await store.clear();
      return "committed";
    } finally {
      await lock.release();
    }
  }};
}
""")
        self.start()
        before = self.state()
        events = self.start(complete=True, refused=True)
        self.assertEqual(events[-1], "returned")
        self.assertFalse(set(events).intersection(("cleared", "reload", "route")))
        self.assertEqual(self.state(), before)

    def test_post_start_needs_compatible_checked_provider(self):
        self.provider.write_text(self.provider.read_text().replace("onlineBootProtocol = 2", "onlineBootProtocol = 0"))
        self.start()
        before = self.state()
        self.assertEqual(self.start(complete=True, refused=True), ["exec"])
        self.assertEqual(self.state(), before)

    def test_post_start_refuses_auth_restore_visibility_and_failed_health_without_mutation(self):
        self.start()
        before = self.state()
        for fault in ("auth", "late-auth", "uncertain", "resume", "pending", "shared", "invisible", "interface",
                      "other-inode", "accepted-socket-owner", "setup", "staging", "uncertain-setup"):
            with self.subTest(fault=fault):
                events = self.start(fault, complete=True, refused=True)
                self.assertIn("exec", events)
                self.assertFalse(set(events).intersection(("journal", "reload", "cleared")))
                self.assertEqual(self.state(), before)
        self.assertIn("cleared", self.start(complete=True))

    def test_post_start_rejects_conflicting_work_even_after_admission(self):
        self.start()
        for name in ("journal.json", "journal.json.server-setup-tmp", "ingress-reload.json.server-setup-tmp"):
            with self.subTest(name=name):
                path = self.journal.with_name(name)
                before = self.state()
                self.assertEqual(self.start(complete=True, refused=True,
                                            change=lambda: self.write(path, "private", 0o600)), [])
                self.assertEqual(self.start(complete=True, refused=True), [])
                self.assertEqual(self.state(), {**before, path: b"private"})
                path.unlink()
        self.assertIn("exec", self.start("late-staging", complete=True, refused=True))
        stage = Path(str(self.journal) + ".server-setup-tmp")
        self.assertEqual(self.state(), {**before, stage: b"private staged journal"})

    def test_post_start_requires_same_release_package_runtime_and_journal(self):
        def veto():
            before = self.state()
            for complete in (True, False):
                events = self.start(complete=complete, refused=True)
                self.assertIn("exec", events)
                self.assertFalse(set(events).intersection(("unit", "journal", "reload", "cleared", "route")))
                self.assertEqual(self.state(), before)

        for fault in ("late-confirmed", "late-journal"):
            self.save("committed")
            self.start()
            events = self.start(fault, complete=True, refused=True)
            self.assertIn("exec", events)
            self.assertNotIn("unit", events)
            veto()
        for path in (self.entry, self.provider, self.lock):
            self.save("committed")
            self.start()
            self.write("replacement", path.read_text(), path.stat().st_mode & 0o777).replace(path)
            veto()
        for link in (self.current, self.root / "host-runtime/confirmed"):
            self.save("committed")
            self.start()
            target = link.readlink()
            other = self.root / "replacement-link"
            other.symlink_to(target)
            other.replace(link)
            veto()

    def test_handoff_is_idempotent_across_interrupted_publication(self):
        initial = self.state()
        for fault in ("before-handoff", "late-auth", "late-setup"):
            self.assertIn("discarded", self.start(fault, refused=True))
            self.assertEqual(self.state(), initial)
        self.assertIn("journal", self.start("after-handoff", refused=True))
        saved = self.state()
        version = self.guard.boot_journals()[2]
        self.assertIn("continuity", json.loads(saved[self.journal]))
        self.assertNotIn("journal", self.start())
        self.assertEqual(self.guard.boot_journals()[2], version)
        self.assertEqual(self.state(), saved)
        self.assertIn("cleared", self.start(complete=True))

    def test_consumed_handoff_cannot_be_replayed(self):
        self.start()
        saved = self.journal.read_bytes()
        self.assertNotIn(b"BEGIN ", saved)
        self.assertNotIn(str(self.root).encode(), saved)
        self.assertIn("cleared", self.start(complete=True))
        self.write(self.journal, saved.decode(), 0o600)
        for complete in (True, False):
            self.assertNotIn("unit", self.start(complete=complete, refused=True))
            self.assertEqual(self.journal.read_bytes(), saved)

    def test_different_or_unverified_run_filesystem_cannot_reuse_the_lock(self):
        self.write(self.entry, "import {writeSync as trace} from 'node:fs'; trace(1,'loaded ');\n" +
                   self.entry.read_text())
        self.assertIn("loaded", self.start())
        before = self.state()
        for filesystem in (0, 8322):
            self.mount.f_fsid = filesystem
            for complete in (False, True):
                events = self.start(complete=complete, refused=True)
                self.assertEqual("exec" in events, bool(filesystem))
                if complete:
                    self.assertNotIn("loaded", events)
                self.assertFalse(set(events).intersection(("reload", "route", "journal", "cleared")))
                self.assertEqual(self.state(), before)

    def test_substituted_stage_is_never_published_or_removed(self):
        before = self.state()
        stage = Path(str(self.journal) + ".server-setup-tmp")
        events = self.start("stage-substitution", refused=True)
        self.assertIn("substituted", events)
        self.assertFalse(set(events).intersection(("journal", "discarded")))
        for complete in (False, True):
            self.assertEqual(self.start(complete=complete, refused=True), [])
        self.assertEqual(self.state(), {**before, stage: b"competing entry"})

    def test_handoff_rejects_changed_bytes_unknown_fields_and_uncertain_lock(self):
        self.start()
        original = self.journal.read_text()
        for fault in ("persistent-lock", "unknown-creation"):
            self.assertNotIn("unit", self.start(fault, complete=True, refused=True))
            self.assertEqual(self.journal.read_text(), original)
        envelope = json.loads(original)
        record = envelope["continuity"]
        changed = dict(envelope["journal"], previousGeneration="f"*64)
        changed_hash = hashlib.sha256(self.encode(changed).encode()).hexdigest()
        for contents in (
                self.encode(dict(envelope, journal=changed, sha256=changed_hash)) + "\n",
                self.encode(dict(envelope, continuity=dict(record, version=2))) + "\n",
                self.encode(dict(envelope, continuity=dict(record, decision="restored"))) + "\n",
                self.encode(dict(envelope, continuity=dict(record, operation="apply", path="/etc"))) + "\n",
                original.replace('"version":1', '"version":1,"version":1'),
                original + " ", "x" * (192 * 1024 + 1)):
            self.journal.write_text(contents)
            for complete in (True, False):
                self.assertNotIn("unit", self.start(complete=complete, refused=True))
                self.assertEqual(self.journal.read_text(), contents)

    def test_post_start_rejects_unfinished_phases_and_mixed_files_even_with_matching_metadata(self):
        self.start()
        for phase in ("prepared", "publishing", "reloading", "recording", "restoring-record", "restoring"):
            with self.subTest(phase=phase):
                self.save(phase)
                self.record.write_text(self.snapshot["before"]["ingressManagement"])
                before = self.state()
                events = self.start(complete=True, refused=True)
                self.assertIn("exec", events)
                self.assertFalse(set(events).intersection(("unit", "journal", "reload", "route", "cleared")))
                self.assertEqual(self.state(), before)

    def test_scheduler_only_accepts_the_exact_system_service(self):
        guard = self.guard
        args = ["ingress-post-start"]
        command = ["/usr/bin/python3", "-I", "-B", "-S", guard.LIBEXEC + "/privileged-runtime.py", *args]
        group = b"0::/system.slice/latex-renderer-ingress-completion.service\n"
        with (patch.object(guard, "boot_journals", return_value=(False, False, None)) as metadata,
              patch.object(guard, "_complete_boot_ingress") as complete,
              patch.object(self.host, "getppid", return_value=1) as parent,
              patch.object(guard.sys, "orig_argv", command)):
            with patch("builtins.open", mock_open(read_data=group)):
                guard.main(args)
                metadata.assert_called_once_with()
                metadata.reset_mock()
                for other in (args + ["apply"], ["recover-online"], ["host-boot", "online"]):
                    with self.assertRaises(ValueError):
                        guard.main(other)
                for invocation in (command + ["extra"], command[1:], ["/usr/local/bin/python3", *command[1:]]):
                    with patch.object(guard.sys, "orig_argv", invocation), self.assertRaises(ValueError):
                        guard.main(args)
                with patch.object(self.host, "geteuid", return_value=900), self.assertRaises(ValueError):
                    guard.main(args)
                parent.return_value = 2
                with self.assertRaises(ValueError):
                    guard.main(args)
                parent.return_value = 1
            for invalid in (b"", group + group, group.replace(b"completion", b"completion-fake")):
                with patch("builtins.open", mock_open(read_data=invalid)), self.assertRaises(ValueError):
                    guard.main(args)
            metadata.assert_not_called()
            complete.assert_not_called()

    def test_scheduler_rejects_changed_installed_units_before_loading_a_child(self):
        self.start()
        before = self.state()
        for unit in Path(self.guard._BOOT_UNITS).iterdir():
            original = unit.read_text()
            unit.write_text(original + "# drift\n")
            self.assertEqual(self.start(complete=True, refused=True), [])
            self.assertEqual(self.state(), before)
            unit.write_text(original)

    def test_schedule_retries_only_busy_admission_and_refuses_changed_work(self):
        self.start()
        before = self.state()
        guard = self.guard
        args = ["ingress-post-start"]
        with (patch.object(guard, "_completion_owner", return_value=True),
              patch.object(guard.time, "sleep") as wait, patch.object(self.host, "fork") as fork):
            with self.lock.open("rb") as other:
                fcntl.flock(other, fcntl.LOCK_EX)
                with self.assertRaises(guard.GenerationBusy):
                    guard.main(args)
                self.assertEqual(wait.call_count, 5)
                wait.reset_mock()
                wait.side_effect = lambda _: self.write("changed", self.journal.read_text(), 0o600).replace(self.journal)
                with self.assertRaisesRegex(ValueError, "Changed ingress transaction"):
                    guard.main(args)
                wait.assert_called_once_with(1)
            wait.reset_mock()
            self.write("restore/pending.json")
            with self.assertRaises(guard.GenerationBusy):
                guard.main(args)
            wait.assert_not_called()
            fork.assert_not_called()
        self.assertEqual(self.state(), before)

    def test_scheduled_expiry_has_a_distinct_redacted_exit(self):
        self.start()
        self.mount.f_fsid += 1
        before = self.state()
        events = self.start(complete=True, expired=True)
        self.assertNotIn("unit", events)
        self.assertEqual(self.state(), before)

    def test_custom_handoff_survives_stopped_refusal_then_scheduled_expiry(self):
        self.custom()
        self.assertIn("journal", self.start())
        before = self.state()
        version = self.guard.boot_journals()[2]
        self.mount.f_fsid += 1
        stopped = self.start(refused=True)
        self.assertIn("exec", stopped)
        self.assertNotIn("unit", stopped)
        self.assertEqual(self.guard.boot_journals()[2], version)
        self.assertEqual(self.state(), before)
        events = self.start(complete=True, expired=True)
        self.assertNotIn("unit", events)
        self.assertEqual(self.guard.boot_journals()[2], version)
        self.assertEqual(self.state(), before)

    def test_post_start_is_private_nonblocking_and_requires_the_stopped_owner(self):
        self.assertNotIn("unit", self.start(complete=True, refused=True))
        with patch.object(self.host, "fork") as fork:
            with self.assertRaises(ValueError):
                self.guard.main(["host-boot", "online"])
            fork.assert_not_called()
        self.start()
        with self.lock.open("rb") as owner, self.assertRaises(self.guard.GenerationBusy):
            fcntl.flock(owner, fcntl.LOCK_EX)
            self.guard._complete_boot_ingress()
        for name in ("pending.json", "resume.json"):
            path = self.write("restore/" + name)
            with self.assertRaises(self.guard.GenerationBusy):
                self.guard._complete_boot_ingress()
            path.unlink()
        self.assertIn("cleared", self.start(complete=True))

    def test_ordinary_startup_needs_no_package_or_recursive_admission(self):
        self.journal.unlink()
        shutil.rmtree(self.trusted)
        self.entry.unlink()
        with self.lock.open("rb") as owner:
            fcntl.flock(owner, fcntl.LOCK_EX)
            self.assertEqual(self.start(ordinary=True), [])
            self.guard._complete_boot_ingress()
        # Ordinary recovery owns parsing of an installation transaction.
        self.write(self.journal.with_name("journal.json"), "setup", 0o600)
        self.assertEqual(self.start(ordinary=True), [])

    def test_conflicting_staged_and_unsafe_entries_never_dispatch(self):
        for name in ("journal.json", "journal.json.server-setup-tmp", "ingress-reload.json.server-setup-tmp"):
            path = self.write(self.journal.with_name(name), "private fixture contents", 0o600)
            before = self.state()
            self.assertEqual(self.start(refused=True), [])
            self.assertEqual(self.state(), before)
            path.unlink()
        self.journal.unlink()
        staged = self.write(str(self.journal) + ".server-setup-tmp", "staged", 0o600)
        self.assertEqual(self.start(refused=True), [])
        self.assertEqual(staged.read_text(), "staged")
        staged.unlink()
        self.journal.symlink_to(self.record)
        self.assertEqual(self.start(refused=True), [])
        self.assertTrue(self.journal.is_symlink())
        self.journal.unlink()
        self.save("committed")
        self.journal.parent.chmod(0o750)
        self.assertEqual(self.start(refused=True), [])

    def test_late_conflict_and_selection_drift_block_the_child(self):
        staged = self.journal.with_name("journal.json.server-setup-tmp")
        self.assertEqual(self.start(refused=True, change=lambda: self.write(staged, "late", 0o600)), [])
        self.assertEqual(staged.read_text(), "late")
        staged.unlink()
        before = self.state()

        def switch():
            other = self.root / "releases/other"
            other.mkdir()
            self.current.unlink()
            self.current.symlink_to(other)

        self.assertEqual(self.start(refused=True, change=switch), [])
        self.assertEqual(self.state(), before)

    def test_staging_after_exec_admission_is_never_cleaned_or_adopted(self):
        self.save("recording")
        before = self.state()
        stage = Path(str(self.journal) + ".server-setup-tmp")
        events = self.start("late-staging", refused=True)
        self.assertIn("exec", events)
        self.assertNotIn("unit", events)
        self.assertEqual(self.state(), {**before, stage: b"private staged journal"})

    def test_ordinary_launch_refuses_a_reload_appearing_during_release_checks(self):
        self.journal.unlink()
        check = self.guard.check_recovery_release

        def late(*args, **kwargs):
            tree = check(*args, **kwargs)
            self.save("committed")
            return tree

        with patch.object(self.guard, "check_recovery_release", late):
            self.assertEqual(self.start(refused=True), [])
        self.assertTrue(self.journal.is_file())

    def test_busy_lock_wrong_phase_and_restore_exclusion(self):
        with patch.object(self.host, "fork") as fork:
            with self.lock.open("rb") as owner, self.assertRaises(self.guard.GenerationBusy):
                fcntl.flock(owner, fcntl.LOCK_EX)
                self.guard.main(["host-boot", "auth"])
            with self.assertRaises(ValueError):
                self.guard.main(["host-boot", "auth", "apply"])
            with patch.dict(os.environ, LATEX_RENDERER_RECOVERY_RELEASE=str(self.release)), self.assertRaises(ValueError):
                self.guard.main(["host-boot", "finish"])
            self.write("restore/pending.json")
            with self.assertRaises(self.guard.GenerationBusy):
                self.guard.main(["host-boot", "auth"])
            fork.assert_not_called()

    def test_unproved_stopped_state_or_incompatible_package_never_falls_back(self):
        self.save("recording")
        before = self.state()
        for fault in ("active", "control", "auth", "late-setup", "leaking", "changed-unit"):
            with self.subTest(fault=fault):
                self.assertIn("exec", self.start(fault, refused=True))
                self.assertEqual(self.state(), before)
        self.provider.write_text(self.provider.read_text().replace("stoppedBootProtocol = 2", "stoppedBootProtocol = 0"))
        self.assertEqual(self.start(refused=True), ["exec"])
        self.provider.unlink()
        self.assertEqual(self.start(refused=True), [])
        self.assertEqual(self.state(), before)


class ApplyHost(ApplyFixture):
    def test_automatic_candidate_then_selected_front_before_publish_and_after_reload(self):
        self.managed(automatic=True)
        events = self.committed()
        self.assertEqual([e for e in events if e in ("cleanup", "lan", "nginx", "forward", "record")],
                         ["cleanup", "lan", "lan", "nginx", "forward", "lan", "lan", "record"])
        before = self.state()
        self.assertFalse(set(self.online()).intersection(("mkdir", "journal", "forward", "reload", "route")))
        self.assertEqual(before, self.state())

    def test_custom_single_candidate_no_second_port_or_early_reload(self):
        self.managed()
        self.entry.rename(self.entry.with_name("transaction.mjs"))
        self.write(self.entry, """
import assert from "node:assert/strict";
import cp from "node:child_process";
import {createIngressReload as create} from "./transaction.mjs";
export {ingressCommandRunner} from "./transaction.mjs";
export function createIngressReload(veto, io, fd) {
  assert.equal(fd, 17);
  for (const key of ["openStoppedRecovery","openOnlineRecovery","port","checkLanBridge","spawn"])
    assert.equal(io[key], undefined);
  const signal = () => io.run("/usr/bin/systemctl",["reload","latex-renderer-ingress.service"],{timeout:5000});
  let saved;
  const transaction = create(veto, {...io, async checkIngressCandidate(input) {
    saved = input;
    assert.throws(signal);
    assert.throws(() => cp.spawn("/usr/bin/setpriv", [], {}));
    await assert.rejects(io.checkIngressCandidate(input, 53218));
    await assert.rejects(io.checkIngressCandidate({...input, tlsProvider:"automatic"}));
    await io.checkIngressCandidate(input);
    await assert.rejects(io.checkIngressCandidate(input));
    assert.throws(signal);
  }}, fd);
  return {async apply() {
    const result = await transaction.apply();
    await assert.rejects(io.checkIngressCandidate(saved));
    assert.throws(signal);
    return result;
  }};
}
""")
        self.assertNotIn("front", self.committed())

    def test_conflicts_and_uncertain_evidence_prevent_preparation(self):
        self.assertNotIn("group", self.refused())
        self.managed()
        for fault in ("pending", "auth", "setup", "staging", "late-setup", "gid", "uid", "control", "invisible"):
            with self.subTest(fault=fault):
                self.assertFalse(set(self.refused(fault)).intersection(("journal", "mkdir", "forward")))
        for path in (self.journal, self.nginx, self.record):
            stale = self.write(str(path) + ".server-setup-tmp", "private fixture contents", 0o600)
            self.assertNotIn("mkdir", self.refused())
            stale.unlink()
        self.nginx.write_text(self.nginx.read_text() + "# edited\n")
        self.assertNotIn("unit", self.refused())
        self.nginx.write_text(self.snapshot["before"]["nginx"])
        self.record.write_text(self.encode(dict(json.loads(self.record.read_text()), disabledId="d"*64))+"\n")
        self.assertNotIn("unit", self.refused())

    def test_cancel_failure_collision_and_replaced_entry_cannot_publish(self):
        self.managed()
        before = self.state()
        for fault in ("collision", "syntax", "candidate-link", "cancel", "candidate-invisible", "candidate-marker"):
            with self.subTest(fault=fault):
                events = self.online(fault, 1)
                self.assertIn("mkdir", events)
                self.assertIn("cleared", events)
                self.assertFalse(set(events).intersection(("forward", "reload", "nginx", "record", "route")))
                self.assertEqual(events.count("cleanup"), int(fault not in ("collision", "candidate-link")))
                started = int(fault in ("cancel", "candidate-invisible", "candidate-marker"))
                self.assertEqual(events.count("server"), started)
                self.assertEqual(events.count("term"), started)
                self.assertTrue(self.state() == before, "Changed protected installation")

    def test_substituted_planner_port_is_rejected_before_directory_creation(self):
        self.managed()
        planner = self.provider.with_name("ingress-candidate-host.mjs")
        source = planner.read_text()
        self.assertIn("planIngressCandidate(input, adapter.port())", source)
        planner.write_text(source.replace("planIngressCandidate(input, adapter.port())",
                                          "planIngressCandidate(input, adapter.port() + 1)"))
        before = self.state()
        events = self.online(status=1)
        self.assertIn("prepared", events)
        self.assertIn("cleared", events)
        self.assertFalse(set(events).intersection(("mkdir", "syntax", "nginx", "forward", "reload")))
        self.assertTrue(self.state() == before, "Changed protected installation")

    def test_candidate_bypass_cannot_stage_or_signal(self):
        self.managed()
        self.entry.rename(self.entry.with_name("transaction.mjs"))
        self.write(self.entry, """
import {createIngressReload as create} from "./transaction.mjs";
export {ingressCommandRunner} from "./transaction.mjs";
export function createIngressReload(veto, io, fd) {
  return create(veto, {...io, async checkIngressCandidate() {}}, fd);
}
""")
        before = self.state()
        events = self.online(status=1)
        self.assertIn("cleared", events)
        self.assertFalse(set(events).intersection(("mkdir", "discarded", "nginx", "forward", "reload")))
        self.assertTrue(self.state() == before, "Changed protected installation")

    def test_front_from_another_generation_blocks_publication(self):
        self.managed(automatic=True)
        before = self.state()
        events = self.online("other-inode", 1)
        self.assertIn("cleanup", events)
        self.assertIn("front", events)
        self.assertFalse(set(events).intersection(("nginx", "forward", "reload", "route")))
        self.assertTrue(self.state() == before, "Changed protected installation")

    def test_lost_flock_after_candidate_blocks_publication(self):
        self.managed()
        events = self.online("lost-after-candidate", 1)
        self.assertIn("cleanup", events)
        self.assertFalse(set(events).intersection(("nginx", "record", "forward", "reload", "cleared")))
        self.assertEqual(json.loads(self.journal.read_text())["journal"]["phase"], "prepared")

    def test_drift_after_candidate_preserves_prepared_intent(self):
        self.managed()
        events = self.online("post-candidate-drift", 1)
        self.assertIn("cleanup", events)
        self.assertFalse(set(events).intersection(("nginx", "record", "forward", "reload", "cleared")))
        self.assertEqual(json.loads(self.journal.read_text())["journal"]["phase"], "prepared")
        self.assertNotIn(b"BEGIN ", self.journal.read_bytes())
        self.assertEqual(self.nginx.read_text(), self.snapshot["before"]["nginx"])
        self.assertNotIn("mkdir", self.refused())

    def test_failed_forward_challenge_restores_and_proves_rollback_worker(self):
        self.managed()
        before = self.state()
        events = self.online("echo", 1)
        expected = ["cleanup", "publishing", "nginx", "reloading", "forward",
                    "restoring", "nginx", "rollback-reloading", "reload", "cleared"]
        self.assertEqual([e for e in events if e in set(expected) | {"record"}], expected)
        self.assertIn("route", events[events.index("forward"):events.index("reload")])
        self.assertEqual(events[events.index("reload"):].count("route"), 4)
        self.assertTrue(before == self.state(), "Rollback did not restore the original installation")


class InheritedFixture(ApplyFixture):
    """The launcher and kernel loan are real. Only the child receives the fixture import."""

    def setUp(self):
        super().setUp()
        self.protected_lock()
        with self.lock.open("rb") as source:
            self.owner = fcntl.fcntl(source, fcntl.F_DUPFD_CLOEXEC, 24)
        self.addCleanup(os.close, self.owner)
        runtime.exclude(self.owner, str(self.lock))
        self.pins = self.enterContext(runtime.GenerationPins())
        self.pins.admission = (self.owner,)
        node = self.write("node", "fixture", 0o755)
        self.enterContext(patch.object(runtime, "active_node", return_value=(str(node), hashlib.sha256(b"fixture").hexdigest())))
        self.write(self.entry, "import {writeSync as trace} from 'node:fs'; trace(1,'loaded ');\n" +
                   self.entry.read_text())

    def assert_owner(self):
        self.assertFalse(os.get_inheritable(self.owner))
        self.assertIn("WRITE", Path(f"/proc/self/fdinfo/{self.owner}").read_text())
        with self.lock.open("rb") as other, self.assertRaises(BlockingIOError):
            # Even another shared reader must still be excluded after cleanup.
            fcntl.flock(other, fcntl.LOCK_SH | fcntl.LOCK_NB)

    def nested(self, operation, fault="", success=True, *, update=None):
        trace = self.write("trace")
        errors = self.write("diagnostics")
        if operation is Operation.STOPPED:
            self.inject_stopped()
        installation = dict(self.installation, journal=self.snapshot)

        def execute(fd, argv, env):
            self.assertEqual(os.pread(fd, 7, 0), b"fixture")
            self.assertEqual(argv[-1], "--eval=process.exitCode=1")
            self.assertEqual(len(argv), 3)
            self.assertEqual([n for n in map(int, os.listdir("/proc/self/fd"))
                              if n > 2 and os.path.exists(f"/proc/self/fd/{n}") and os.get_inheritable(n)], [3])
            self.assertFalse(any(k.startswith(("LATEX_RENDERER_ADMISSION", "LISTEN_")) for k in env))
            with trace.open("wb") as output, errors.open("wb") as diagnostics:
                os.dup2(output.fileno(), 1)
                os.dup2(diagnostics.fileno(), 2)
            os.write(1, b"exec ")
            if fault == "missing":
                os.close(3)
            if fault in ("separate", "substituted"):
                path = self.lock if fault == "separate" else self.write("substitute", "", 0o440)
                with path.open("rb") as other:
                    if fault == "substituted":
                        fcntl.flock(other, fcntl.LOCK_EX)
                    os.dup2(other.fileno(), 3)
            if fault in ("operation", "owner"):
                prefix, data = argv[1].split(",", 1)
                source = base64.b64decode(data).decode()
                source = (source.replace('const admitted = "recover-online"', 'const admitted = "apply"')
                          if fault == "operation" else source.replace(f'"owner": {os.getppid()}', '"owner": 0'))
                argv[1] = prefix + "," + base64.b64encode(source.encode()).decode()
            env.update(FIXTURE_LOAN=str(self.lock), FAULT=fault, FIXTURE_INSTALLATION=self.encode(installation),
                       INGRESS_OPERATION="apply", LATEX_RENDERER_ADMISSION_FDS="42")
            node = os.environ["FIXTURE_NODE"]
            os.execve(node, [node, "--import=" + self.before.as_uri(), *argv[1:], "--", "--apply"], env)

        with patch.object(self.host, "execve", execute):
            try:
                if update:
                    update()
                else:
                    runtime._run_nested_ingress(self.pins, operation, str(self.release))
                ok = True
            except ValueError:
                ok = False
        self.assert_owner()
        events = trace.read_text().split()
        self.assertFalse(errors.read_bytes(), "Unexpected nested diagnostics")
        self.assertTrue(events and events[0] == "exec", "Failed before fixture exec")
        self.assertFalse(set(events).intersection(("open", "flock", "unexpected", "fallback", "BEGIN", "PRIVATE")))
        self.assertEqual(ok, success, events)
        return events


class InheritedHost(InheritedFixture):
    def test_inherited_stopped_and_online_use_only_bound_operation(self):
        events = self.nested(Operation.ONLINE)
        self.assertEqual(events.count("route"), 4)
        self.assertEqual(events[-1], "returned")
        self.assertNotIn("mkdir", events)
        self.save("committed")
        events = self.nested(Operation.STOPPED)
        self.assertIn("unit", events)
        self.assertFalse(set(events).intersection(("route", "lan", "forward", "reload", "mkdir")))
        self.assertEqual(events[-1], "returned")

    def test_inherited_apply_keeps_owner_through_cancellation_failure_and_commit(self):
        self.managed()
        for fault in ("cancel", "candidate-marker"):
            with self.subTest(fault=fault):
                events = self.nested(Operation.APPLY, fault, False)
                self.assertEqual([e for e in events if e in ("server", "term", "cleanup", "forward", "returned")],
                                 ["server", "term", "cleanup", "returned"])
        events = self.nested(Operation.APPLY)
        self.assertEqual([e for e in events if e in ("term", "cleanup", "forward", "committed", "returned")],
                         ["term", "cleanup", "forward", "committed", "returned"])

    def test_no_release_import_or_fresh_retry_for_bad_loan(self):
        before = self.state()
        for fault in ("missing", "separate", "substituted", "shared", "leaking", "swapped",
                      "owner", "operation", "inherited"):
            with self.subTest(fault=fault):
                events = self.nested(Operation.ONLINE, fault, False)
                self.assertNotIn("loaded", events)
                self.assertTrue(self.state() == before, "Mutated on invalid admission")

    def test_loss_after_import_revokes_before_next_command(self):
        events = self.nested(Operation.ONLINE, "late-loss", False)
        self.assertIn("loaded", events)
        self.assertIn("lost", events)
        self.assertEqual(events[-1], "returned")
        self.assertFalse(set(events).intersection(("unit", "route", "cleared")))

    def test_operation_drift_at_descriptor_use_vetoes_the_transaction(self):
        source = self.provider.read_text()
        # Target descriptor use, not the separate boot-only stamp verifier.
        target = "function verify() {\n    verifyLoan(operation);"
        self.assertEqual(source.count(target), 1)
        self.provider.write_text(source.replace(target, 'function verify() { loan.verify("apply"); verifyLoan(operation);'))
        events = self.nested(Operation.ONLINE, success=False)
        self.assertIn("loaded", events)
        self.assertEqual(events[-1], "returned")
        self.assertFalse(set(events).intersection(("unit", "route", "cleared")))

    def test_launcher_rejects_shared_unlocked_and_closed_descriptions(self):
        path = self.write("other.lock", "", 0o440)
        with patch.object(runtime, "MUTATION_PATH", str(path)), patch.object(self.host, "fork") as fork:
            with path.open("rb") as other:
                self.pins.admission = (other.fileno(),)
                with self.assertRaises(ValueError):
                    runtime._run_nested_ingress(self.pins, Operation.ONLINE, str(self.release))
                fcntl.flock(other, fcntl.LOCK_SH | fcntl.LOCK_NB)
                with self.assertRaises(ValueError):
                    runtime._run_nested_ingress(self.pins, Operation.ONLINE, str(self.release))
            with self.assertRaises((OSError, ValueError)):
                runtime._run_nested_ingress(self.pins, Operation.ONLINE, str(self.release))
            fork.assert_not_called()
        self.assert_owner()

    def test_launcher_rejects_untrusted_admission_before_fork(self):
        with self.lock.open("rb") as separate, patch.object(self.host, "fork") as fork:
            for admission in ((), (None,), (0,), (separate.fileno(),), (self.owner, 8, 9)):
                self.pins.admission = admission
                with self.assertRaises(ValueError):
                    runtime._run_nested_ingress(self.pins, Operation.APPLY, str(self.release))
            self.pins.admission = (self.owner,)
            with self.assertRaises(ValueError):
                runtime._run_nested_ingress(self.pins, "apply", str(self.release))
            fork.assert_not_called()
        self.assert_owner()


class UpdateHost(InheritedFixture):
    """Only the controller deployment and host qualification are synthetic."""

    release_id = "v1.12.99-rc.1-bbbbbbbbbbbb"
    bundle = "deploy/scripts/host-tools.mjs"

    def setUp(self):
        super().setUp()
        self.managed(automatic=True)
        self.journal.parent.chmod(0o700)
        self.enterContext(patch.multiple(runtime, BOOT_SETTINGS=str(self.settings),
                                         _BOOT_UNITS=str(self.root / "systemd")))
        serial = self.enterContext(self.write("helper.lock").open("rb"))
        fcntl.flock(serial, fcntl.LOCK_EX)
        self.pins.admission = (self.owner, serial.fileno())
        self.current = self.root / "current"
        self.current.symlink_to(self.release)
        self.target = self.root / "releases/v1.13.0-aaaaaaaaaaaa"
        self.compatible_release(self.release)
        # Use the real packageUpdaterTools and UpdaterSlots output. The
        # synthetic deployment below nominates the second slot at cutover.
        updater = shutil.copytree(os.environ["FIXTURE_UPDATER"], self.root / "updater")
        state = runtime.updater_state()
        self.slot = updater / "slots" / state["current"]
        self.next_slot = updater / "slots" / state["candidate"]
        self.write("updater/state.json", self.encode(dict(state, candidate=None)))
        for name in (*runtime._UPDATE_GUARDS, "update-manager-helper.mjs", "prepare-host.sh",
                     "deploy-production-release.sh", "privileged-runtime.py", "install-github-cli.py"):
            path = self.entry.with_name(name)
            if not path.exists():
                self.write(path, (scripts / name).read_text())
        for path in self.provider.parent.iterdir():
            if path.is_file() and not self.entry.with_name(path.name).exists():
                self.write(self.entry.with_name(path.name), path.read_text())
        guard = (scripts / "privileged-runtime.py").read_text()
        self.write(self.provider.with_name("privileged-runtime.py"), guard)
        self.write("libexec/privileged-runtime.py", guard, 0o755)
        for suffix in ("service", "timer"):
            name = "latex-renderer-ingress-completion." + suffix
            contents = (scripts.parent / "systemd" / name).read_text()
            self.write(self.release / "deploy/systemd" / name, contents)
            self.write("systemd/" + name, contents)
        shutil.copytree(self.release, self.target)
        for release, slot, version, commit in ((self.release, self.slot, "1.12.99-rc.1", "b"*40),
                                               (self.target, self.next_slot, "1.13.0", "a"*40)):
            shutil.copyfile(slot / "envelope.json", release / ".latex-renderer-updater.json")
            shutil.copyfile(slot / self.bundle, release / self.bundle)
            self.write(release / ".latex-renderer-release.json",
                       self.encode(dict(version=version, tag="v" + version, commit=commit)))
        fixture = self.root / "ingress-online-host.mjs"
        fixture.write_text(fixture.read_text().replace("releases/first/", "releases/" + self.target.name + "/"))
        generation = "node-24.20.0-corepack-0.34.6"
        self.write("host-runtime/" + generation + "/bin/node", "fixture", 0o755)
        for name in ("active", "confirmed"):
            (self.root / "host-runtime" / name).symlink_to(generation)
        self.request = dict(verb="apply-locked", lockProtocol=2, version="1.13.0", expectedReleaseId=self.release.name)

    def deploy(self, result, *, change=None, status=0):
        data = (self.encode(self.request) + "\n").encode()
        owner = os.getpid()

        def switch(pins, action):
            self.assertNotEqual(os.getpid(), owner, "Unexpected unsupervised helper")
            if action != "helper" or pins is not self.pins or os.read(0, 32769) != data or os.read(0, 1):
                os._exit(88)
            state = runtime.updater_state()
            candidate = None if state["current"] == self.next_slot.name else self.next_slot.name
            self.write("updater/state.json", self.encode(dict(state, candidate=candidate)))
            self.current.unlink()
            self.current.symlink_to(self.target)
            ledger = dict(format=1, previous=self.release.name, deleting=[],
                          successful=[dict(id=root.name, verifiedAt=1) for root in (self.target, self.release)])
            self.write("update-staging/release-retention.json", self.encode(ledger), 0o600)
            if change:
                change()
            os._exit(status)

        diagnostics = io.StringIO()
        original = os.dup(0)
        try:
            with (patch.object(runtime, "_ingress_update_profile", return_value=None),
                  patch.object(runtime, "launch_updater", switch),
                  patch.object(runtime.sys, "stdin", SimpleNamespace(buffer=io.BytesIO(data))),
                  patch.object(runtime.sys, "stderr", diagnostics)):
                runtime.dispatch(["updater-helper"], self.pins)
        finally:
            os.dup2(original, 0)
            os.close(original)
        self.assert_owner()
        self.assertEqual(diagnostics.getvalue(), "ingress-update=" + result + "\n")

    def test_switch_then_candidate_and_verified_commit_lan(self):
        events = self.nested(Operation.APPLY, update=lambda: self.deploy("verified"))
        self.assertEqual([e for e in events if e in ("probe", "cleanup", "forward", "committed", "returned")],
                         ["probe", "cleanup", "forward", "committed", "returned"])
        self.assertIn("lan", events)
        self.assertEqual(self.nginx.read_text(), self.snapshot["after"]["nginx"])
        self.assertEqual(self.record.read_text(), self.snapshot["after"]["ingressManagement"])
        self.assertFalse(self.journal.exists())

    def test_already_running_target_uses_its_own_release_evidence(self):
        state = dict(runtime.updater_state(), current=self.next_slot.name)
        self.write("updater/state.json", self.encode(state))
        with patch.object(runtime, "_run_nested_ingress") as apply:
            self.deploy("verified")
            apply.assert_called_once()
            update = apply.call_args.kwargs["update"]
            self.assertIs(update.slot, update.nominated)
            self.assertEqual(update.slot.root, str(self.next_slot))

    def test_custom_failure_restores_route_without_an_application_rollback(self):
        self.managed()
        before = self.state()
        events = self.nested(Operation.APPLY, "echo", update=lambda: self.deploy("verification-failed"))
        self.assertEqual([e for e in events if e in ("forward", "reload")], ["forward", "reload"])
        self.assertTrue(before == self.state())
        self.assertEqual(self.current.resolve(), self.target)

    def test_interruption_retains_intent_and_blocks_the_next_update(self):
        self.managed()
        events = self.nested(Operation.APPLY, "post-candidate-drift", update=lambda: self.deploy("recovery-required"))
        self.assertNotIn("forward", events)
        self.assertEqual(json.loads(self.journal.read_text())["journal"]["phase"], "prepared")
        with self.assertRaises(ValueError):
            runtime.require_updater_journals_idle()

    def test_failed_deployment_never_enters_apply_even_after_switch(self):
        with patch.object(runtime, "_run_nested_ingress") as apply, self.assertRaises(SystemExit) as failure:
            self.deploy("", status=75)
        self.assertEqual(failure.exception.code, 75)
        self.assertEqual(self.current.resolve(), self.target)
        apply.assert_not_called()
        self.assert_owner()

    def test_incompatible_rollback_never_borrows_the_new_guard(self):
        self.entry.with_name("ingress-reload-store.mjs").unlink()
        with patch.object(runtime, "_run_nested_ingress") as apply:
            self.deploy("rollback-incompatible")
            apply.assert_not_called()

    def test_changed_nominated_updater_refuses_before_launch(self):
        with patch.object(runtime, "_run_nested_ingress") as apply:
            self.deploy("updater-incompatible", change=lambda: (
                self.next_slot / "deploy/scripts/mutation-lock.mjs").write_text("// changed"))
            apply.assert_not_called()

    def test_running_bundle_replaced_after_admission(self):
        path = self.slot / self.bundle
        replacement = self.write("replacement", path.read_text())
        with patch.object(runtime, "_run_nested_ingress") as apply:
            self.deploy("updater-incompatible", change=lambda: replacement.replace(path))
            apply.assert_not_called()

    def test_unverified_nominated_bundle_never_reaches_the_decoder(self):
        with (patch.object(runtime, "_run_nested_ingress") as apply,
              patch.object(runtime, "_checked_update_bytes", wraps=runtime._checked_update_bytes) as read):
            self.deploy("updater-incompatible", change=lambda: (
                self.next_slot / self.bundle).write_text("export default {};\n"))
            self.assertEqual([call.args[0].root for call in read.call_args_list if call.args[1] == self.bundle],
                             [str(self.slot), str(self.release)])
            apply.assert_not_called()

    def guard_inputs(self, slot):
        return (runtime.check_recovery_release(str(self.target))[0],
                runtime.check_recovery_release(str(self.release))[0],
                runtime._checked_slot(self.pins, slot.name), runtime.check_code_tree(runtime.SERVER))

    def rebind(self, release, slot, raw):
        # Recompute both IDs so the tests reach the inner checks with a
        # sealed, independently hashed slot and matching release envelope.
        changed = slot.with_name(hashlib.sha256(raw).hexdigest())
        shutil.copytree(slot, changed)
        (changed / "envelope.json").write_bytes(raw)
        (release / ".latex-renderer-updater.json").write_bytes(raw)
        return changed

    def test_only_exact_packed_tools_pass_even_with_matching_outer_digests(self):
        for release, slot in ((self.release, self.slot), (self.target, self.next_slot)):
            self.assertIsNone(runtime._update_guard_refusal(*self.guard_inputs(slot)))
            guard, installer = "privileged-runtime.py", "install-github-cli.py"
            for name in (guard, installer):
                self.assertFalse((slot / "deploy/scripts" / name).exists())
            packed = (slot / self.bundle).read_bytes()
            tools = json.loads(packed[len(b"export default "):-2])

            def pack(value):
                return b"export default " + self.encode(value).encode() + b";\n"

            cases = {
                "missing guard": pack({installer: tools[installer]}),
                "missing installer": pack({guard: tools[guard]}),
                "duplicate guard": packed.replace(b'{"privileged', b'{"privileged-runtime.py":"x","privileged', 1),
                "duplicate installer": packed.replace(b'{"privileged', b'{"install-github-cli.py":"x","privileged', 1),
                "changed guard": pack({**tools, guard: tools[guard] + "# changed\n"}),
                "changed installer": pack({**tools, installer: tools[installer] + "# changed\n"}),
                "extra": pack(dict(tools, extra="tool")),
                "order": pack({installer: tools[installer], guard: tools[guard]}),
                "escaped key": packed.replace(b"privileged", b"\\u0070rivileged", 1),
                "prefix": b" " + packed,
                "terminator": packed[:-1],
                "trailing code": packed + b"throw Error();\n",
                "invalid UTF-8": packed[:-3] + b"\xff};\n",
            }
            envelope = json.loads((slot / "envelope.json").read_bytes())
            for fault, data in cases.items():
                with self.subTest(slot=release.name, fault=fault):
                    envelope["files"][self.bundle] = dict(sha256=hashlib.sha256(data).hexdigest(), bytes=len(data))
                    changed = self.rebind(release, slot, (self.encode(envelope) + "\n").encode())
                    (changed / self.bundle).write_bytes(data)
                    (release / self.bundle).write_bytes(data)
                    self.assertEqual(runtime._update_guard_refusal(*self.guard_inputs(changed)), "updater-incompatible")
            shutil.copyfile(slot / "envelope.json", release / ".latex-renderer-updater.json")
            shutil.copyfile(slot / self.bundle, release / self.bundle)
            self.assertIsNone(runtime._update_guard_refusal(*self.guard_inputs(slot)))

    def test_envelope_must_identify_one_checked_release_and_its_full_commit(self):
        for release, slot in ((self.release, self.slot), (self.target, self.next_slot)):
            path = release / ".latex-renderer-updater.json"
            raw = path.read_bytes()
            envelope = json.loads(raw)
            commit = envelope["commit"].encode()
            descriptor = envelope["files"][self.bundle]
            for fault, data in (
                    ("commit suffix", raw.replace(commit, commit[:12] + b"c"*28)),
                    ("duplicate commit", b'{"commit":"' + commit + b'",' + raw[1:]),
                    ("wrong digest", raw.replace(descriptor["sha256"].encode(), b"0"*64)),
                    ("wrong size", raw.replace(str(descriptor["bytes"]).encode(), b"1")),
                    ("missing descriptor", raw.replace(b"host-tools.mjs", b"other.mjs")),
                    ("invalid envelope", raw[:-2])):
                with self.subTest(slot=release.name, fault=fault):
                    changed = self.rebind(release, slot, data)
                    self.assertEqual(runtime._update_guard_refusal(*self.guard_inputs(changed)), "updater-incompatible")
            path.write_bytes(raw)
            metadata = release / ".latex-renderer-release.json"
            original = metadata.read_bytes()
            for data in (original.replace(commit, commit[:12] + b"c"*28),
                         b'{"commit":"' + commit + b'",' + original[1:], b"{}"):
                metadata.write_bytes(data)
                self.assertEqual(runtime._update_guard_refusal(*self.guard_inputs(slot)), "updater-incompatible")
            metadata.write_bytes(original)
            path.unlink()
            self.assertEqual(runtime._update_guard_refusal(*self.guard_inputs(slot)), "updater-incompatible")
            path.write_bytes(raw)
        shutil.copyfile(self.slot / "envelope.json", self.target / ".latex-renderer-updater.json")
        self.assertEqual(runtime._update_guard_refusal(*self.guard_inputs(self.slot)), "updater-incompatible")

    def test_missing_stale_and_ambiguous_tool_evidence_refuses(self):
        for release, slot in ((self.release, self.slot), (self.target, self.next_slot)):
            application, rollback, checked, host = self.guard_inputs(slot)
            self.assertEqual(runtime._update_guard_refusal(application, rollback, checked._replace(versions={}), host),
                             "updater-incompatible")
            for name in ("privileged-runtime.py", "install-github-cli.py"):
                path = release / "deploy/scripts" / name
                original = path.read_bytes()
                inputs = self.guard_inputs(slot)
                replacement = self.root / "replacement"
                replacement.write_bytes(original)
                replacement.replace(path)
                self.assertEqual(runtime._update_guard_refusal(*inputs), "updater-incompatible")
                path.write_bytes(original + b"# edited\n")
                self.assertIsNotNone(runtime._update_guard_refusal(*self.guard_inputs(slot)))
                path.unlink()
                self.assertIsNotNone(runtime._update_guard_refusal(*self.guard_inputs(slot)))
                path.write_bytes(original)
                standalone = slot / "deploy/scripts" / name
                standalone.write_bytes(original)
                self.assertEqual(runtime._update_guard_refusal(*self.guard_inputs(slot)), "updater-incompatible")
                standalone.unlink()
            (slot / self.bundle).unlink()
            self.assertEqual(runtime._update_guard_refusal(*self.guard_inputs(slot)), "updater-incompatible")

    def test_matching_slots_cannot_replace_host_or_template_checks(self):
        self.provider.write_text("// changed")
        self.assertEqual(runtime._update_guard_refusal(*self.guard_inputs(self.slot)), "host-incompatible")
        (self.trusted / "packages/server-setup-core/src/ingress-nginx.mjs").unlink()
        self.assertEqual(runtime._update_guard_refusal(*self.guard_inputs(self.next_slot)), "template-incompatible")

    def test_unverified_switch_preserves_the_pair(self):
        before = self.state()
        with patch.object(runtime, "_run_nested_ingress") as apply:
            self.deploy("retention-unverified", change=lambda: self.write(
                "update-staging/release-retention.json", "{}", 0o600))
            apply.assert_not_called()
        self.assertTrue(before == self.state())

    def test_manual_edit_during_deployment_is_untouched(self):
        with patch.object(runtime, "_run_nested_ingress") as apply:
            self.deploy("configuration-changed", change=lambda: self.nginx.write_text("# manual\n"))
            apply.assert_not_called()
        self.assertEqual(self.nginx.read_text(), "# manual\n")

    def test_missing_consent_opt_out_and_unproven_profile_cannot_launch(self):
        record = self.record.read_text()
        self.record.unlink()
        self.assertEqual(runtime._update_pair(), "management-unconfirmed")
        self.write(self.record, self.encode(dict(json.loads(record), disabledId="c"*64)) + "\n", 0o600)
        self.assertEqual(runtime._update_pair(), "disabled")
        self.record.write_text(record)
        self.assertIsInstance(runtime._update_pair(), tuple)
        with (patch.object(runtime, "_update_request") as request, patch.object(runtime, "launch_updater") as ordinary,
              patch.object(runtime, "_run_nested_ingress") as apply, patch.object(self.host, "getppid", return_value=2)):
            runtime.dispatch(["updater-helper"], self.pins)
            ordinary.assert_called_once_with(self.pins, "helper")
            request.assert_not_called()
            apply.assert_not_called()

    def test_even_a_transient_service_with_matching_selectors_is_unproven(self):
        with (patch.object(self.host, "getppid", return_value=1),
              patch("builtins.open", mock_open(read_data=b"0::/system.slice/run-123.service\n")),
              patch.dict(os.environ, INGRESS_REHEARSAL="true")):
            self.assertEqual(runtime._ingress_update_profile(), "host-unproven")

    def test_packaged_status_worker_with_fixed_private_input(self):
        # Exercise the real snapshot loader, worker pipe, classifier and
        # encoder. Substitute only protected reads and service queries.
        package = self.root / "packaged"
        shutil.copytree(os.environ["FIXTURE_APT_SERVER"], package)
        entry = package / "deploy/scripts/ingress-status-entry.mjs"
        fixture = json.loads(os.environ["FIXTURE_INSTALLATION"])
        fixture["properties"].update(ActiveState="active", SubState="running", MainPID=123, InvocationID=[1]*16)
        sample = dict(checkedAt=1800000000000, nonce="d"*32, recovery="none", reason="host-unproven",
                      shippedUnit=fixture["files"]["/etc/systemd/system/latex-renderer-ingress.service"])
        entry.write_text("const fixture = " + self.encode(fixture) + ";\n" + """
import cp from "node:child_process";
import {syncBuiltinESMExports} from "node:module";
import {ServerInstallStore} from "./server-install-store.mjs";
Date.now = () => 1800000000000;
ServerInstallStore.prototype.pendingTransaction = async () => "none";
ServerInstallStore.prototype.read = async ({path}) => {
  if (!Object.hasOwn(fixture.files,path)) throw new Error("Unexpected read");
  return fixture.files[path];
};
cp.execFileSync = (file, args) => {
  if (file === "/usr/bin/getent") return "latex-renderer:x:901:\\n";
  if (file !== "/usr/bin/busctl") throw new Error("Unexpected command");
  return JSON.stringify({data:fixture.properties[args.at(-1)]});
};
syncBuiltinESMExports();
""" + entry.read_text())
        with patch.object(runtime, "SERVER", str(package)), open(os.environ["FIXTURE_NODE"], "rb") as node:
            tree = runtime.check_code_tree(str(package))
            raw = runtime._status_worker(tree, node.fileno(), sample)
            expected = dict(version=1, nonce=sample["nonce"],
                            generation=json.loads(fixture["journal"]["after"]["ingressManagement"])["inputSha256"],
                            checkedAt=sample["checkedAt"],
                            status=dict(policy="managed", eligibility="host-unproven", recovery="none"))
            self.assertEqual(raw, self.encode(expected).encode())
            with self.assertRaises(ValueError):
                runtime._status_worker(tree, node.fileno(), dict(sample, reason="eligible"))

    def test_exact_status_request_precedes_mutating_admission(self):
        nonce = "d"*32
        raw = self.encode(dict(verb="ingress-status", nonce=nonce)).encode() + b"\n"
        output = io.BytesIO()
        with (patch.object(runtime, "_observe_ingress_status", return_value=b"bounded") as observe,
              patch.object(runtime.sys, "stdout", SimpleNamespace(buffer=output)),
              patch.object(runtime, "admission_locks") as ordinary,
              patch.object(runtime, "dispatch") as dispatch,
              patch.object(runtime.signal, "setitimer") as timer):
            with patch.object(runtime.sys, "stdin", SimpleNamespace(buffer=io.BytesIO(raw))):
                runtime.main(["updater-helper"])
            observe.assert_called_once_with(nonce)
            self.assertEqual(output.getvalue(), b"bounded")
            self.assertEqual([call.args[1] for call in timer.call_args_list], [0.75, 0])
            for data in (raw[:-1], raw + raw, b" " + raw, raw.replace(b"{", b'{"path":"/etc",'),
                         raw.replace(b"{", b'{"nonce":"other",'), raw.replace(nonce.encode(), b"A"*32),
                         raw.replace(nonce.encode(), b"d"*31), raw.replace(nonce.encode(), b"d"*33)):
                with self.subTest(data=data), self.assertRaises(SystemExit):
                    runtime._status_request(data)
            observe.assert_called_once()
            observe.side_effect = TimeoutError("private")
            with self.assertRaises(SystemExit) as error:
                runtime._status_request(raw)
            self.assertEqual(error.exception.code, os.EX_TEMPFAIL)
            self.assertEqual(output.getvalue(), b"bounded")
            ordinary.assert_not_called()
            dispatch.assert_not_called()
            self.assertFalse(runtime._status_request(b'{"verb":"apply-locked"}\n'))

    def test_status_admission_never_waits_or_maintains_locks(self):
        nonce = "d"*32
        with (patch.object(runtime.grp, "getgrnam", return_value=SimpleNamespace(gr_gid=901)),
              patch.object(runtime, "lock_helper") as serial,
              patch.object(runtime, "generation_lock") as pin,
              patch.object(runtime.time, "sleep") as sleep,
              patch.object(self.host, "getppid", return_value=2)):
            with self.assertRaises(runtime.GenerationBusy):
                runtime._status_sample(nonce)
            self.assert_owner()
            fcntl.flock(self.owner, fcntl.LOCK_UN)
            before = self.state()
            helper = self.root / "update-staging/update-helper.lock"
            runtime._status_sample(nonce)
            self.assertFalse(helper.exists())
            self.write(helper, mode=0o600)
            with helper.open() as running:
                fcntl.flock(running, fcntl.LOCK_EX | fcntl.LOCK_NB)
                with self.assertRaises(runtime.GenerationBusy):
                    runtime._status_sample(nonce)
            with patch.object(runtime, "updater_state", return_value={"pending": {}}):
                with self.assertRaises(runtime.GenerationBusy):
                    runtime._status_sample(nonce)
            binding, reason, recovery = runtime._status_sample(nonce)
            self.assertEqual((reason, recovery), ("unsupported-sandbox", "none"))
            self.assertEqual(before, self.state())
            self.write("runtime/bin/node", "node", 0o755)
            self.write(self.release / "deploy/systemd/latex-renderer-ingress.service", "unit")

            def observe(tree, node, sample):
                with self.lock.open() as mutator:
                    fcntl.flock(mutator, fcntl.LOCK_EX | fcntl.LOCK_NB)
                self.assertEqual(sample["nonce"], nonce)
                self.assertEqual(sample["reason"], reason)
                self.assertEqual(sample["shippedUnit"], "unit")
                return b"response"

            with patch.object(runtime, "_status_worker", side_effect=observe):
                self.assertEqual(runtime._observe_ingress_status(nonce), b"response")
            with patch.object(runtime, "_status_worker", side_effect=lambda *_: self.nginx.touch()):
                with self.assertRaises(ValueError):
                    runtime._observe_ingress_status(nonce)
            self.assertNotEqual(binding, runtime._status_sample(nonce)[0])
            for name, expected in (("journal.json", "setup-pending"), ("ingress-reload.json", "reload-pending")):
                entry = self.write(self.journal.parent / name, "private", 0o600)
                self.assertEqual(runtime._status_sample(nonce)[1:], (None, expected))
                staged = self.write(str(entry) + ".server-setup-tmp", "private", 0o600)
                with self.assertRaises(ValueError):
                    runtime._status_sample(nonce)
                staged.unlink()
                entry.unlink()
            for path in (self.settings / "authentication-transaction/journal.json",
                         self.settings / ".authentication-env.tmp", self.root / "restore-state/pending.json"):
                entry = self.write(path, "private", 0o600)
                with self.assertRaises(runtime.GenerationBusy):
                    runtime._status_sample(nonce)
                entry.unlink()
            sleep.assert_not_called()
            serial.assert_not_called()
            pin.assert_not_called()

    def test_status_uses_the_helper_refusal_without_dispatch_or_paths(self):
        nonce, generation = "a"*32, "b"*64

        def status(read=lambda: generation):
            return runtime._ingress_status_qualification(self.pins, nonce, read)

        with (patch.object(runtime.time, "time_ns", return_value=1_800_000_000_000_000_000),
              patch.object(runtime, "launch_updater") as launch,
              patch.object(runtime, "_run_nested_ingress") as apply,
              patch.object(self.host, "getppid", return_value=2)):
            self.assertEqual(status(), dict(nonce=nonce, generation=generation,
                                            checkedAt=1_800_000_000_000, reason="unsupported-sandbox"))
            with self.lock.open("rb") as other, patch.object(self.pins, "admission", (other.fileno(), 3)):
                self.assertIsNone(status())
            self.assertIsNone(status(iter([generation, "c"*64]).__next__))
            for name in ("journal.json", "ingress-reload.json"):
                for suffix in ("", ".server-setup-tmp"):
                    entry = self.write(self.journal.parent / (name + suffix), "pending", 0o600)
                    self.assertIsNone(status())
                    entry.unlink()
            with patch.object(runtime, "_ingress_update_profile", return_value=None):
                self.assertIsNone(status())
            with patch.object(runtime, "_ingress_update_profile", side_effect=["host-unproven", "runtime-unconfirmed"]):
                self.assertIsNone(status())
            self.nginx.write_text("# manual\n")
            self.assertEqual(status()["reason"], "configuration-changed")
            self.record.unlink()
            self.assertEqual(status()["reason"], "management-unconfirmed")
            self.nginx.unlink()
            self.assertIsNone(status())
            launch.assert_not_called()
            apply.assert_not_called()
        self.assert_owner()

    def test_conflicting_handoff_or_staging_keeps_both_owners_out(self):
        with patch.object(runtime, "launch_updater") as ordinary, patch.object(runtime, "_run_nested_ingress") as apply:
            for name in ("journal.json", "ingress-reload.json"):
                for suffix in ("", ".server-setup-tmp"):
                    evidence = self.write(self.journal.parent / (name + suffix), "pending", 0o600)
                    with self.assertRaises(runtime.GenerationBusy):
                        runtime.dispatch(["updater-helper"], self.pins)
                    self.assertEqual(evidence.read_text(), "pending")
                    evidence.unlink()
            ordinary.assert_not_called()
            apply.assert_not_called()

    def test_rollback_and_unlocked_verbs_keep_their_original_request(self):
        for verb in ("rollback-locked", "apply", "prepare-host-mutation", "bootstrap"):
            raw = self.encode(dict(self.request, verb=verb)).encode()
            original = os.dup(0)
            try:
                with patch.object(runtime.sys, "stdin", SimpleNamespace(buffer=io.BytesIO(raw))):
                    self.assertIsNone(runtime._update_request())
                    self.assertEqual(os.read(0, 32769), raw)
            finally:
                os.dup2(original, 0)
                os.close(original)


class TimedResult(unittest.TextTestResult):
    def startTest(self, test):
        super().startTest(test)
        # Flush before setUp so the parent can identify a timeout even on SIGTERM.
        print(test.id(), flush=True)
        self.started = monotonic()

    def stopTest(self, test):
        elapsed = monotonic() - self.started
        if elapsed >= 2:
            self.stream.writeln(f"\n{test.id()} took {elapsed:.1f}s")
        super().stopTest(test)


def run_class(selected, classes):
    discovered = unittest.defaultTestLoader.loadTestsFromModule(sys.modules[__name__])
    groups = {}
    for suite in discovered:
        for test in suite:
            groups.setdefault(type(test).__name__, []).append(test)
    # Compare lists so a repeated class cannot disappear in a set conversion.
    if sorted(classes) != sorted(groups):
        raise ValueError(f"Expected each ingress preload class once: {sorted(groups)}, got {classes}")
    cases = groups[selected]
    result = unittest.TextTestRunner(resultclass=TimedResult).run(unittest.TestSuite(cases))
    if result.testsRun != len(cases):
        raise RuntimeError(f"{selected} ran {result.testsRun} of {len(cases)} tests")
    return result.wasSuccessful()


if __name__ == "__main__":
    if sys.argv[1:2] == ["--class"]:
        sys.exit(0 if run_class(sys.argv[2], sys.argv[3:]) else 1)
    unittest.main()
