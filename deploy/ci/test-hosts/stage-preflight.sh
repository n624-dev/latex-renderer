#!/bin/bash
# Run at repository root. Overlay the result on a disposable Debian 13 guest
# with Node 24, age, ACL tools, Python, tar, util-linux and busybox. Persist
# /opt across kernel reboot. See preflight-installed.py for guest identities.
set -euo pipefail
root=${1:?supply a new directory for the guest overlay}
mkdir "$root"
root=$(realpath "$root")
mkdir -p "$root"/{legacy,keys,backups,tagged,seed/bootstrap-v1,seed/slots,usr/local/libexec}
cp deploy/ci/test-hosts/preflight-installed.py "$root/test.py"
cp deploy/scripts/{privileged-runtime.py,prepare-legacy-upgrade.py,mutation-lock.mjs,host-mutation-boot.mjs} "$root/usr/local/libexec/"
for name in activation transport slot-entry; do
  cp "deploy/scripts/updater-$name.mjs" "$root/usr/local/libexec/latex-renderer-updater-$name.mjs"
done
cp deploy/scripts/{updater-bootstrap,updater-entry,updater-slots,published-release,release-attestation,release-version,release-archive,mutation-lock}.mjs "$root/seed/bootstrap-v1/"
for unit in update-manager.service update-manager.socket updater-recovery.service backup-verify.service; do
  git show "v1.7.4:deploy/systemd/latex-renderer-$unit" > "$root/tagged/latex-renderer-$unit"
done
git archive v1.7.4 deploy/scripts packages/server-setup-core/src packages/database/src/storage-file.ts packages/shared/src/locale.ts |
  tar -x -C "$root/legacy"
OVERLAY="$root" node --input-type=module <<'JS'
import {stageLegacyUnitPolicy} from "./deploy/scripts/host-mutation-policy.mjs";
import {mkdirSync, writeFileSync} from "node:fs";
import {dirname, join} from "node:path";
await stageLegacyUnitPolicy((name, contents) => {
  const file = join(process.env.OVERLAY, "overrides", name);
  mkdirSync(dirname(file), {recursive:true});
  writeFileSync(file, contents);
});
JS
python3 -I -B -S - "$root" <<'PY'
from pathlib import Path
import hashlib
import json
import sqlite3
import subprocess
import sys
import tempfile

root = Path(sys.argv[1])
seed = root / "seed"


def tagged(name):
    return subprocess.check_output(["git", "show", "v1.7.4:" + name])


def digest(data):
    return hashlib.sha256(data).hexdigest()


files = {}
for name in json.loads(tagged("deploy/updater-files.json")):
    data = tagged(name)
    files[name] = dict(bytes=len(data), sha256=digest(data))
    dest = seed / "slot" / name
    dest.parent.mkdir(exist_ok=True, parents=True)
    dest.write_bytes(data)
commit = subprocess.check_output(["git", "rev-parse", "v1.7.4^{}"], text=True).strip()
manifest = dict(schemaVersion=1, version="1.7.4", commit=commit, requiredNodeMajor=24, files=files)
envelope = (json.dumps(manifest, separators=(",", ":")) + "\n").encode()
(seed / "slot/envelope.json").write_bytes(envelope)
slot = digest(envelope)
(seed / "slot").rename(seed / "slots" / slot)
(seed / "state.json").write_text(json.dumps(dict(schemaVersion=1, current=slot, candidate=None,
                                                 pending=None, previous=None)))
key = root / "keys/age-identity"
subprocess.run(["age-keygen", "-o", key], check=True)
recipient = subprocess.check_output(["age-keygen", "-y", key], text=True).strip()
with tempfile.TemporaryDirectory() as directory:
    db = Path(directory) / "renderer.sqlite3"
    con = sqlite3.connect(db)
    con.execute("create table schema_migrations(version integer, applied_at text)")
    con.close()
    manifest = dict(format=1, database=dict(size=db.stat().st_size, sha256=digest(db.read_bytes())))
    db.with_name("manifest.json").write_text(json.dumps(manifest))
    data = subprocess.check_output(["tar", "cf", "-", "manifest.json", db.name], cwd=directory)
    archive = root / "backups/latex-renderer-2026-12-21T01-10-12.000Z.tar.age"
    subprocess.run(["age", "-r", recipient, "-o", archive], input=data, check=True)
PY
cat > "$root/legacy/advisory.mjs" <<'JS'
import {fetchAdvisoryCatalog, advisoryPublicationBranch, advisoryFilename} from "./deploy/scripts/security-advisories.mjs";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import assert from "node:assert/strict";

const payload = JSON.stringify({version:2, sourceCommit:"a".repeat(40), publishedAt:new Date().toISOString(), advisories:[]});
const contents = Buffer.from(JSON.stringify({payload, bundle:{}}));
const git = (type, bytes) => createHash("sha1").update(type + " " + bytes.length + "\0").update(bytes).digest();
const tree = git("tree", Buffer.concat([Buffer.from("100644 " + advisoryFilename + "\0"), git("blob", contents)]));
const head = {name:advisoryPublicationBranch, commit:{sha:"b".repeat(40), commit:{tree:{sha:tree.toString("hex")}}}};
const result = await fetchAdvisoryCatalog({
  fetchImpl: async url => new Response(url.startsWith("https://api.") ? JSON.stringify(head) : contents),
  verify: (args, cwd) => execFileSync("/usr/local/bin/gh", args, {cwd}),
  directory: "/tmp",
  maxAgeMs: 600000,
});
assert.equal(result.commit, head.commit.sha);
JS
