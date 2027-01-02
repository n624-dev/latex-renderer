import assert from "node:assert/strict";
import { isIPv4 } from "node:net";
import { mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import {
  readSetupDatabase,
  setupDatabasePath,
} from "../../scripts/server-setup-state.mjs";

const admin = "latex-renderer-admin-api.service";
const file = "/run/ci-google-fonts.hosts";

// The update relay is private. The product rejects a private peer before
// opening a socket. Remove exactly that alias in one reader's mount
// namespace only. No proxy, custom transport, token or new trust anchor.
export function publicFontHosts(original) {
  const lines = original.split("\n");
  const aliases = lines.filter((line) =>
    /^(?:\d{1,3}\.){3}\d{1,3}[ \t]+api\.github\.com[ \t]*$/.test(line),
  );
  assert.equal(aliases.length, 1);
  const gateway = aliases[0].split(/[ \t]/)[0];
  assert(
    isIPv4(gateway) &&
      /^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/.test(gateway),
  );
  const hosts = lines.filter((line) => line !== aliases[0]).join("\n");
  assert(!/api\.github\.com/i.test(hosts));
  return hosts;
}

function index() {
  return readSetupDatabase(setupDatabasePath, (db) =>
    db
      .prepare("SELECT fetched_at,digest FROM font_google_index WHERE slot=1")
      .get(),
  );
}

async function verify(unit, show, expected) {
  const pid = show(unit, "MainPID");
  assert.match(pid, /^[1-9]\d*$/);
  assert.equal(show(unit, "User"), "latex-renderer");
  assert.equal(show(unit, "Group"), "latex-renderer");
  assert.equal(show(unit, "ProtectSystem"), "strict");
  assert.equal(show(unit, "NoNewPrivileges"), "yes");
  assert.equal(
    await realpath("/proc/" + pid + "/cwd"),
    await realpath("/opt/latex-renderer/current"),
  );
  assert(
    !(await readFile("/proc/" + pid + "/environ", "utf8"))
      .split("\0")
      .some((v) =>
        /^(?:NODE_OPTIONS|[A-Z_]*GITHUB_TOKEN|GH_TOKEN|HTTPS?_PROXY|ALL_PROXY)=/i.test(
          v,
        ),
      ),
  );
  assert(
    (await readFile("/proc/" + pid + "/root/etc/hosts", "utf8")) === expected,
  );
  return pid;
}

export async function googleAttempt({ ctl, show, record }, add, unit = admin) {
  assert(
    [
      admin,
      "latex-renderer-internal-api.service",
      "latex-renderer-remote-mcp.service",
    ].includes(unit),
  );
  const directory = "/run/systemd/system/" + unit + ".d";
  const dropin = directory + "/91-ci-google-fonts.conf";
  const original = await readFile("/etc/hosts", "utf8");
  const hosts = publicFontHosts(original);
  ctl("start", unit);
  const before = await verify(unit, show, original);
  if (unit === admin) assert(!index(), "Google index already present");
  const proof = { relayUnchanged: false, restored: false, freshIndex: false };
  await mkdir(directory, { recursive: true });
  await writeFile(file, hosts, { flag: "wx", mode: 0o644 });
  try {
    await writeFile(
      dropin,
      "[Service]\nBindReadOnlyPaths=" + file + ":/etc/hosts\n",
      { flag: "wx" },
    );
    try {
      ctl("daemon-reload");
      ctl("restart", unit);
      proof.adminPid = await verify(unit, show, hosts);
      assert.notEqual(proof.adminPid, before);
      assert((await readFile("/etc/hosts", "utf8")) === original);
      const start = Date.now();
      try {
        await add();
      } finally {
        const row = index();
        if (row && unit === admin) {
          assert(row.fetched_at >= start && row.fetched_at <= Date.now());
          assert.match(row.digest, /^[a-f0-9]{64}$/);
          proof.freshIndex = true;
          proof.indexDigest = row.digest;
        }
        assert.equal(await verify(unit, show, hosts), proof.adminPid);
      }
    } finally {
      await rm(dropin);
      ctl("daemon-reload");
      ctl("restart", unit);
      proof.restoredPid = await verify(unit, show, original);
      proof.restored =
        proof.restoredPid !== proof.adminPid &&
        !show(unit, "DropInPaths").includes(dropin);
      proof.relayUnchanged =
        (await readFile("/etc/hosts", "utf8")) === original;
    }
  } finally {
    await rm(file);
    if (unit === admin) await record("stable-font-google", proof);
  }
  assert(proof.restored && proof.relayUnchanged);
  return proof;
}
